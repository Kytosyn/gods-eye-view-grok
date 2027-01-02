// Deterministic HTTP-level tests for the keyless proxy rate limits
// (gev/src/data/keylessProxyGuard.js wired onto the /api mounts in
// gev/vite.config.js). The real handlers are collected with
// collectGevMiddlewares() and served behind a node:http server; upstream fetch
// is stubbed, the disk cache root is a temp dir, and no live network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import {
  KEYLESS_PROXY_LIMITS,
  KEYLESS_PROXY_RETRY_AFTER_SECONDS,
  guardKeylessProxy,
  keylessProxyLimit,
  makeKeylessProxyLimiter,
} from './keylessProxyGuard.js';
import {
  VERCEL_CLIENT_IP_HEADERS,
  clientKey,
  normalizeClientIp,
  socketClientKey,
} from './proxyHttp.js';

// Must be set BEFORE gev/vite.config.js is imported: several proxy factories
// resolve their disk cache path at construction time.
const TEST_CACHE_DIR = path.join(os.tmpdir(), `gev-keyless-guard-${process.pid}-${Date.now()}`);
process.env.GEV_CACHE_DIR = TEST_CACHE_DIR;
process.env.OPENSKY_AUTH_MODE = 'anon';
delete process.env.AISSTREAM_API_KEY;
delete process.env.OPENWATERS_API_TOKEN;
delete process.env.PELYR_API_KEY;
delete process.env.PELYR_ENABLED;
delete process.env.OPENSKY_CLIENT_ID;
delete process.env.OPENSKY_CLIENT_SECRET;
delete process.env.OPENSKY_USERNAME;
delete process.env.OPENSKY_PASSWORD;

const viteConfig = await import('../../vite.config.js');

const TLE_BODY = [
  'ISS (ZARYA)',
  '1 25544U 97067A   27001.50000000  .00000000  00000-0  00000-0 0  9999',
  '2 25544  51.6400 208.9163 0006317  69.9969 292.9567 15.49815348 00000',
  '',
].join('\n');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const realFetch = globalThis.fetch;
const upstreamCalls = [];
globalThis.fetch = async (url) => {
  const u = String(url);
  upstreamCalls.push(u);
  if (u.startsWith('https://opensky-network.org/api/states/all')) {
    return jsonResponse({ time: Math.floor(Date.now() / 1000), states: [] });
  }
  if (u.startsWith('https://celestrak.org/NORAD/elements/gp.php')) {
    return new Response(TLE_BODY, { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  if (u.startsWith('https://meri.digitraffic.fi/api/ais/v1/locations')) {
    return jsonResponse({
      features: [
        {
          mmsi: 230000001,
          geometry: { type: 'Point', coordinates: [24.9, 60.15] },
          properties: { timestampExternal: Date.now() - 1000, sog: 8.5, cog: 90, heading: 90 },
        },
      ],
    });
  }
  if (u.startsWith('https://meri.digitraffic.fi/api/ais/v1/vessels')) {
    return jsonResponse([
      { mmsi: 230000001, name: 'TEST VESSEL', shipType: 80, imo: 9000001, destination: 'HELSINKI' },
    ]);
  }
  throw new Error(`unexpected upstream fetch in keylessProxyGuard test: ${u}`);
};

/** Connect-style prefix match: mount === url, url under mount/, or query. */
function mountMatches(mount, url) {
  if (mount === '/') return true;
  return url === mount || url.startsWith(`${mount}/`) || url.startsWith(`${mount}?`);
}

/** Collect the real /api stack and serve it on an ephemeral local port. */
async function startStack() {
  const stack = viteConfig.collectGevMiddlewares();
  const server = http.createServer((req, res) => {
    const entry = stack.find((e) => mountMatches(e.path, req.url));
    if (!entry) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    if (entry.path !== '/') {
      let rest = req.url.slice(entry.path.length);
      if (!rest || rest.startsWith('?')) rest = `/${rest}`;
      req.url = rest;
    }
    Promise.resolve(entry.handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(String(err));
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    request(urlPath, { localAddress = '127.0.0.1', method = 'GET', headers = {} } = {}) {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: urlPath,
            method,
            localAddress,
            agent: false,
            headers: { connection: 'close', ...headers },
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
          },
        );
        req.on('error', reject);
        req.end();
      });
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// --- Rate limit table ------------------------------------------------------

test('KEYLESS_PROXY_LIMITS covers every requested keyless mount with the agreed caps', () => {
  const expected = {
    '/api/opensky': { max: 60, globalMax: 180 },
    '/api/celestrak': { max: 60, globalMax: 300 },
    '/api/launches': { max: 60, globalMax: 180 },
    '/api/adsblol/mil': { max: 60, globalMax: 180 },
    '/api/adsbdb': { max: 60, globalMax: 180 },
    '/api/ais-live': { max: 60, globalMax: 180 },
    '/api/terrain/heights': { max: 120, globalMax: 400 },
    '/api/gbfs': { max: 60, globalMax: 180 },
    '/api/cctv': { max: 60, globalMax: 180 },
  };
  for (const [mount, limit] of Object.entries(expected)) {
    assert.ok(KEYLESS_PROXY_LIMITS[mount], `missing rate limit for ${mount}`);
    assert.equal(KEYLESS_PROXY_LIMITS[mount].max, limit.max, `${mount} max`);
    assert.equal(KEYLESS_PROXY_LIMITS[mount].globalMax, limit.globalMax, `${mount} globalMax`);
  }
  // Track backfill mounts hit the same OpenSky / adsb.lol upstreams.
  assert.equal(KEYLESS_PROXY_LIMITS['/api/opensky-track'].max, 60);
  assert.equal(KEYLESS_PROXY_LIMITS['/api/adsblol/trace'].max, 60);
  for (const [mount, limit] of Object.entries(KEYLESS_PROXY_LIMITS)) {
    assert.ok(Number.isInteger(limit.max) && limit.max > 0, `${mount} max is a positive integer`);
    assert.ok(
      Number.isInteger(limit.globalMax) && limit.globalMax >= limit.max,
      `${mount} globalMax >= max`,
    );
  }
  // vite.config re-exports the same table (the module that wires the mounts).
  assert.equal(viteConfig.KEYLESS_PROXY_LIMITS, KEYLESS_PROXY_LIMITS);
});

test('keylessProxyLimit throws for an unconfigured mount instead of defaulting to unlimited', () => {
  assert.throws(() => keylessProxyLimit('/api/not-a-proxy'), /no keyless proxy rate limit/);
});

// --- Guard helper (unit) ---------------------------------------------------

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}

test('guardKeylessProxy writes the geocode-shaped 429 with Retry-After: 10 and stops the handler', () => {
  const limiter = makeKeylessProxyLimiter('/api/x', { table: { '/api/x': { max: 2, globalMax: 10 } } });
  const makeReq = (addr) => ({ socket: { remoteAddress: addr } });

  assert.equal(guardKeylessProxy('/api/x', makeReq('10.0.0.1'), fakeRes(), limiter), true);
  assert.equal(guardKeylessProxy('/api/x', makeReq('10.0.0.1'), fakeRes(), limiter), true);

  const res = fakeRes();
  assert.equal(guardKeylessProxy('/api/x', makeReq('10.0.0.1'), res, limiter), false);
  assert.equal(res.statusCode, 429);
  assert.equal(res.headers['Content-Type'], 'application/json');
  assert.equal(res.headers['Retry-After'], String(KEYLESS_PROXY_RETRY_AFTER_SECONDS));
  assert.equal(res.headers['Retry-After'], '10');
  assert.deepEqual(JSON.parse(res.body), { error: 'rate limit exceeded' });
});

test('guardKeylessProxy requires a limiter', () => {
  assert.throws(
    () => guardKeylessProxy('/api/x', { socket: { remoteAddress: '10.0.0.1' } }, fakeRes(), undefined),
    /rate limiter is required/,
  );
});

test('globalMax backstop blocks a fresh client key once the window total is reached', () => {
  const limiter = makeKeylessProxyLimiter('/api/x', { table: { '/api/x': { max: 2, globalMax: 3 } } });
  const reqFrom = (addr) => ({ socket: { remoteAddress: addr } });
  // Client A spends its per-client budget (2) but the global window has room.
  assert.equal(guardKeylessProxy('/api/x', reqFrom('10.0.0.1'), fakeRes(), limiter), true);
  assert.equal(guardKeylessProxy('/api/x', reqFrom('10.0.0.1'), fakeRes(), limiter), true);
  // Client B is not starved yet; its first hit reaches globalMax (3).
  assert.equal(guardKeylessProxy('/api/x', reqFrom('10.0.0.2'), fakeRes(), limiter), true);
  // Client C — a brand-new key — is blocked by the global backstop.
  const blocked = fakeRes();
  assert.equal(guardKeylessProxy('/api/x', reqFrom('10.0.0.3'), blocked, limiter), false);
  assert.equal(blocked.statusCode, 429);
});

test('each mount owns independent counters', () => {
  const table = { '/api/a': { max: 1, globalMax: 5 }, '/api/b': { max: 1, globalMax: 5 } };
  const a = makeKeylessProxyLimiter('/api/a', { table });
  const b = makeKeylessProxyLimiter('/api/b', { table });
  const req = { socket: { remoteAddress: '10.0.0.1' } };
  assert.equal(guardKeylessProxy('/api/a', req, fakeRes(), a), true);
  assert.equal(guardKeylessProxy('/api/a', req, fakeRes(), a), false);
  assert.equal(guardKeylessProxy('/api/b', req, fakeRes(), b), true, '/api/b is unaffected by /api/a');
});

// --- HTTP-level proof against the real handlers ---------------------------

function assertRateLimited(res, mount) {
  assert.equal(res.status, 429, `${mount}: over-limit request returns 429 (got ${res.status})`);
  assert.equal(res.headers['retry-after'], '10', `${mount}: Retry-After: 10`);
  assert.match(String(res.headers['content-type']), /application\/json/, `${mount}: JSON content type`);
  assert.deepEqual(JSON.parse(res.body), { error: 'rate limit exceeded' }, `${mount}: 429 body`);
}

test('GET /api/opensky: 60 requests pass (cache headers intact), the 61st is 429 with Retry-After, a second client key still passes', async () => {
  const h = await startStack();
  try {
    const first = await h.request('/api/opensky', { localAddress: '127.0.0.1' });
    assert.equal(first.status, 200, `first /api/opensky status (body: ${first.body.slice(0, 200)})`);
    assert.ok(first.headers['x-opensky-cache'], 'X-OpenSky-Cache header preserved on 200');
    assert.equal(first.headers['x-opensky-cache'], 'MISS');
    for (let i = 1; i < 60; i += 1) {
      const r = await h.request('/api/opensky', { localAddress: '127.0.0.1' });
      assert.equal(r.status, 200, `request ${i + 1}/60 status`);
    }
    const over = await h.request('/api/opensky', { localAddress: '127.0.0.1' });
    assertRateLimited(over, '/api/opensky');
    const second = await h.request('/api/opensky', { localAddress: '127.0.0.2' });
    assert.equal(second.status, 200, 'second client key gets its own 60/min budget');
    assert.ok(second.headers['x-opensky-cache'], 'cache header preserved for second client');
    // The first client is still blocked.
    assertRateLimited(
      await h.request('/api/opensky', { localAddress: '127.0.0.1' }),
      '/api/opensky (still blocked)',
    );
  } finally {
    await h.close();
  }
});

test('GET /api/celestrak/stations: 60 requests pass with x-tle-cache, the 61st is 429, a second client key still passes', async () => {
  const h = await startStack();
  try {
    const celestrakMax = KEYLESS_PROXY_LIMITS['/api/celestrak'].max;
    const first = await h.request('/api/celestrak/stations', { localAddress: '127.0.0.1' });
    assert.equal(first.status, 200, `first /api/celestrak/stations status (body: ${first.body.slice(0, 200)})`);
    assert.ok(['MISS', 'HIT'].includes(first.headers['x-tle-cache']), 'x-tle-cache present on 200');
    for (let i = 1; i < celestrakMax; i += 1) {
      const r = await h.request('/api/celestrak/stations', { localAddress: '127.0.0.1' });
      assert.equal(r.status, 200, `request ${i + 1}/${celestrakMax} status`);
      assert.ok(['MISS', 'HIT'].includes(r.headers['x-tle-cache']), `x-tle-cache on request ${i + 1}`);
    }
    const over = await h.request('/api/celestrak/stations', { localAddress: '127.0.0.1' });
    assertRateLimited(over, '/api/celestrak');
    const second = await h.request('/api/celestrak/stations', { localAddress: '127.0.0.2' });
    assert.equal(second.status, 200, 'second client key gets its own 60/min budget');
    assert.equal(second.headers['x-tle-cache'], 'HIT', 'second client still served from the warm cache');
  } finally {
    await h.close();
  }
});

test('GET /api/ais-live: 60 requests pass, the 61st is 429, a second client key still passes', async () => {
  const h = await startStack();
  try {
    const first = await h.request('/api/ais-live', { localAddress: '127.0.0.1' });
    assert.equal(first.status, 200, `first /api/ais-live status (body: ${first.body.slice(0, 200)})`);
    assert.equal(JSON.parse(first.body).provider, 'digitraffic', 'keyless Digitraffic payload unchanged');
    for (let i = 1; i < 60; i += 1) {
      const r = await h.request('/api/ais-live', { localAddress: '127.0.0.1' });
      assert.equal(r.status, 200, `request ${i + 1}/60 status`);
    }
    const over = await h.request('/api/ais-live', { localAddress: '127.0.0.1' });
    assertRateLimited(over, '/api/ais-live');
    const second = await h.request('/api/ais-live', { localAddress: '127.0.0.2' });
    assert.equal(second.status, 200, 'second client key gets its own 60/min budget');
  } finally {
    await h.close();
  }
});

// The other mounts in the table: prove each real handler is guarded at the
// top (requests below the cap reach the handler's normal response — 4xx/5xx
// here because no upstream is needed/queried — and the cap + 1 is a 429).
const OTHER_GUARDED = [
  { mount: '/api/launches', path: '/api/launches', method: 'POST' },
  { mount: '/api/adsblol/mil', path: '/api/adsblol/mil' },
  { mount: '/api/adsbdb', path: '/api/adsbdb' },
  { mount: '/api/terrain/heights', path: '/api/terrain/heights' },
  { mount: '/api/gbfs', path: '/api/gbfs' },
  { mount: '/api/cctv', path: '/api/cctv' },
  { mount: '/api/opensky-track', path: '/api/opensky-track' },
  { mount: '/api/adsblol/trace', path: '/api/adsblol/trace' },
];

/** Silence handler console noise (offline upstream warnings) for one test. */
async function withQuietConsole(fn) {
  const saved = { warn: console.warn, error: console.error, log: console.log };
  console.warn = () => {};
  console.error = () => {};
  console.log = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

test('every remaining keyless mount is guarded: max requests pass through, the next is 429', async () => {
  await withQuietConsole(async () => {
    const h = await startStack();
    try {
      for (const { mount, path, method = 'GET' } of OTHER_GUARDED) {
        const max = KEYLESS_PROXY_LIMITS[mount].max;
        for (let i = 0; i < max; i += 1) {
          const r = await h.request(path, { method, localAddress: '127.0.0.1' });
          assert.notEqual(r.status, 429, `${mount}: request ${i + 1}/${max} must not be rate limited early`);
        }
        const over = await h.request(path, { method, localAddress: '127.0.0.1' });
        assertRateLimited(over, mount);
      }
    } finally {
      await h.close();
    }
  });
});

// --- Deployment-aware client key (CoS review cycle 7) ----------------------
//
// On a deployed Vercel function the socket peer is the edge network, shared by
// every viewer, so the key must come from the platform-set client IP headers.
// Locally (VERCEL unset) the socket peer stays the key exactly as before.

test('clientKey is deployment-aware: platform client IP on Vercel, socket peer locally, socket fallback without a usable header', () => {
  // VERCEL unset (dev server / preview / tests): the socket peer is the key and
  // any forwarding header is ignored — a client-supplied header must not mint
  // fresh quota.
  assert.equal(clientKey({ headers: { 'x-real-ip': '203.0.113.7' }, socket: { remoteAddress: '127.0.0.1' } }, {}), '127.0.0.1');
  assert.equal(clientKey({ headers: { 'x-vercel-forwarded-for': '203.0.113.7' }, socket: { remoteAddress: '127.0.0.2' } }, {}), '127.0.0.2');
  assert.equal(clientKey({ socket: { remoteAddress: '127.0.0.3' } }, {}), '127.0.0.3');
  assert.equal(clientKey({}, {}), 'local', 'existing no-socket placeholder unchanged');

  const vercel = { VERCEL: '1' };
  const req = (headers, remoteAddress = '10.0.0.1') => ({ headers, socket: { remoteAddress } });
  // Two viewers share the same edge peer socket but key differently.
  assert.equal(clientKey(req({ 'x-real-ip': '203.0.113.7' }), vercel), '203.0.113.7');
  assert.equal(clientKey(req({ 'x-real-ip': '198.51.100.9' }), vercel), '198.51.100.9');
  // x-forwarded-for alone is never used (client-controlled header).
  assert.equal(clientKey(req({ 'x-forwarded-for': '203.0.113.7' }), vercel), '10.0.0.1');
  // x-vercel-forwarded-for is preferred over x-real-ip when both are present.
  assert.equal(
    clientKey(req({ 'x-vercel-forwarded-for': '198.51.100.9', 'x-real-ip': '203.0.113.7' }), vercel),
    '198.51.100.9',
  );
  // Only platform headers are consulted, in the documented order.
  assert.deepEqual([...VERCEL_CLIENT_IP_HEADERS], ['x-vercel-forwarded-for', 'x-real-ip']);
  // No trustworthy header → the socket key, never a shared constant.
  assert.equal(clientKey(req({ 'x-real-ip': 'not-an-ip' }), vercel), '10.0.0.1');
  assert.equal(clientKey(req({ 'x-real-ip': '' }), vercel), '10.0.0.1');
  assert.equal(clientKey(req({}), vercel), '10.0.0.1');
  // Works against a Fetch Headers object too (the deployed adapter builds one).
  const fetchReq = { headers: new Headers({ 'x-real-ip': '203.0.113.44' }), socket: { remoteAddress: '10.0.0.1' } };
  assert.equal(clientKey(fetchReq, vercel), '203.0.113.44');
  assert.equal(socketClientKey(req({ 'x-real-ip': '203.0.113.7' })), '10.0.0.1');
});

test('normalizeClientIp canonicalises platform header values and rejects non-addresses', () => {
  assert.equal(normalizeClientIp('203.0.113.7'), '203.0.113.7');
  assert.equal(normalizeClientIp(' 203.0.113.7 '), '203.0.113.7');
  assert.equal(normalizeClientIp('::ffff:203.0.113.7'), '203.0.113.7', 'IPv4-mapped IPv6 folds to IPv4');
  assert.equal(normalizeClientIp('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(normalizeClientIp('2001:DB8::1'), '2001:db8::1');
  assert.equal(normalizeClientIp('203.0.113.7:51234'), '203.0.113.7');
  // A list resolves to the right-most (edge-side) address, never the client's
  // left-most entry.
  assert.equal(normalizeClientIp('1.2.3.4, 203.0.113.7'), '203.0.113.7');
  assert.equal(normalizeClientIp('unknown, not-an-ip'), '');
  assert.equal(normalizeClientIp(''), '');
  assert.equal(normalizeClientIp(undefined), '');
  assert.equal(normalizeClientIp('not-an-ip'), '');
});

test('VERCEL=1: globalMax still fires before any viewer reaches max when viewers share the budget', () => {
  process.env.VERCEL = '1';
  try {
    const limiter = makeKeylessProxyLimiter('/api/x', { table: { '/api/x': { max: 10, globalMax: 3 } } });
    const reqFrom = (ip) => ({ headers: { 'x-real-ip': ip }, socket: { remoteAddress: '10.0.0.1' } });
    // Three distinct viewers, one request each: the window total reaches 3.
    for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
      assert.equal(guardKeylessProxy('/api/x', reqFrom(ip), fakeRes(), limiter), true, `${ip} inside the global budget`);
    }
    // A fourth, brand-new viewer is stopped by the global backstop long before
    // any per-viewer `max` (10) is reached.
    const blocked = fakeRes();
    assert.equal(guardKeylessProxy('/api/x', reqFrom('203.0.113.4'), blocked, limiter), false);
    assert.equal(blocked.statusCode, 429);
  } finally {
    delete process.env.VERCEL;
  }
});

test('VERCEL=1: viewer A exhausts its own 60/min bucket (61st → 429) while viewer B on the same peer socket still gets 200', async () => {
  process.env.VERCEL = '1';
  const h = await startStack();
  try {
    const viewerA = { 'x-real-ip': '203.0.113.7' };
    const viewerB = { 'x-real-ip': '198.51.100.9' };
    for (let i = 1; i <= 60; i += 1) {
      const r = await h.request('/api/opensky', { headers: viewerA });
      assert.equal(r.status, 200, `viewer A request ${i}/60 (body: ${r.body.slice(0, 120)})`);
    }
    const over = await h.request('/api/opensky', { headers: viewerA });
    assertRateLimited(over, '/api/opensky viewer A 61st');
    const b = await h.request('/api/opensky', { headers: viewerB });
    assert.equal(b.status, 200, 'viewer B has its own bucket on the same edge peer socket');
    assert.ok(b.headers['x-opensky-cache'], 'cache header preserved for viewer B');
    // Viewer A is still blocked, viewer B's own 61st trips its own bucket.
    assertRateLimited(await h.request('/api/opensky', { headers: viewerA }), '/api/opensky viewer A still blocked');
    for (let i = 2; i <= 60; i += 1) {
      const r = await h.request('/api/opensky', { headers: viewerB });
      assert.equal(r.status, 200, `viewer B request ${i}/60`);
    }
    assertRateLimited(await h.request('/api/opensky', { headers: viewerB }), '/api/opensky viewer B 61st');
  } finally {
    await h.close();
    delete process.env.VERCEL;
  }
});

test('VERCEL=1: 70 distinct viewers (different x-real-ip, x-forwarded-for, x-vercel-forwarded-for, one peer socket) each get their own quota — no 429 at request 61', async () => {
  process.env.VERCEL = '1';
  const h = await startStack();
  try {
    const statuses = [];
    const first429 = [];
    for (let n = 1; n <= 70; n += 1) {
      const ip = `198.51.100.${n}`;
      const r = await h.request('/api/celestrak/stations', {
        headers: { 'x-real-ip': ip, 'x-forwarded-for': ip, 'x-vercel-forwarded-for': ip },
      });
      statuses.push(r.status);
      if (r.status === 429) first429.push(n);
    }
    assert.deepEqual(first429, [], `no viewer is rate limited at one request each (429s at: ${first429.join(',')})`);
    assert.equal(statuses.filter((s) => s === 200).length, 70, 'all 70 viewers served');
    assert.equal(statuses[60], 200, 'request 61 is a new viewer bucket, not the 61st hit on one bucket');
  } finally {
    await h.close();
    delete process.env.VERCEL;
  }
});

test('VERCEL=1: one viewer rotating x-forwarded-for with a fixed x-real-ip stays in one bucket', async () => {
  process.env.VERCEL = '1';
  const h = await startStack();
  try {
    const max = KEYLESS_PROXY_LIMITS['/api/ais-live'].max;
    const fixed = '203.0.113.7';
    for (let i = 1; i <= max; i += 1) {
      const r = await h.request('/api/ais-live', {
        headers: { 'x-real-ip': fixed, 'x-forwarded-for': `192.0.2.${i}`, 'x-vercel-forwarded-for': fixed },
      });
      assert.equal(r.status, 200, `rotating x-forwarded-for request ${i}/${max} status`);
    }
    // Same viewer, a brand-new x-forwarded-for value: still the 61st hit.
    const over = await h.request('/api/ais-live', {
      headers: { 'x-real-ip': fixed, 'x-forwarded-for': '192.0.2.250', 'x-vercel-forwarded-for': fixed },
    });
    assertRateLimited(over, '/api/ais-live rotating x-forwarded-for');
    // A different platform client IP is a different viewer.
    const other = await h.request('/api/ais-live', {
      headers: { 'x-real-ip': '198.51.100.9', 'x-forwarded-for': '192.0.2.250', 'x-vercel-forwarded-for': '198.51.100.9' },
    });
    assert.equal(other.status, 200, 'another viewer is not blocked by the rotating-header client');
  } finally {
    await h.close();
    delete process.env.VERCEL;
  }
});

test('VERCEL unset: the socket peer stays the key — rotating x-real-ip does not mint quota locally', async () => {
  delete process.env.VERCEL;
  const h = await startStack();
  try {
    const max = KEYLESS_PROXY_LIMITS['/api/celestrak'].max;
    for (let i = 1; i <= max; i += 1) {
      // Headers a local client could send; they must be ignored off Vercel.
      const r = await h.request('/api/celestrak/stations', { headers: { 'x-real-ip': `198.51.100.${i}` } });
      assert.equal(r.status, 200, `local request ${i}/${max} status`);
    }
    const over = await h.request('/api/celestrak/stations', { headers: { 'x-real-ip': '198.51.100.240' } });
    assertRateLimited(over, '/api/celestrak local socket key');
    // A second real socket peer still has its own bucket (existing behaviour).
    const second = await h.request('/api/celestrak/stations', { localAddress: '127.0.0.2' });
    assert.equal(second.status, 200, 'second local socket peer keeps its own budget');
  } finally {
    await h.close();
  }
});

test('cleanup: restore fetch and remove the temp cache dir', async () => {
  globalThis.fetch = realFetch;
  await fsp.rm(TEST_CACHE_DIR, { recursive: true, force: true });
});
