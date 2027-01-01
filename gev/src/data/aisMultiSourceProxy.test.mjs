// @ts-nocheck
// HTTP-level tests for the multi-source /api/ais-live handler: one failing
// source must never take the others down, rows merge and de-duplicate by MMSI
// with accurate source labels, and Pelyr stays opt-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TEST_CACHE_DIR = path.join(os.tmpdir(), `gev-ais-multisource-${process.pid}-${Date.now()}`);
process.env.GEV_CACHE_DIR = TEST_CACHE_DIR;
delete process.env.AISSTREAM_API_KEY;
delete process.env.OPENWATERS_API_TOKEN;
delete process.env.PELYR_API_KEY;
delete process.env.PELYR_ENABLED;
delete process.env.OPENWATERS_BOUNDING_BOXES;
delete process.env.AISSTREAM_BOUNDING_BOXES;

const viteConfig = await import('../../vite.config.js');

const realFetch = globalThis.fetch;
/** @type {Array<{url: string, headers: Object}>} */
let upstreamCalls = [];
let pelyrPayload = null;

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  upstreamCalls.push({ url: u, headers: init.headers || {} });
  if (u.startsWith('https://meri.digitraffic.fi/api/ais/v1/locations')) {
    return new Response(JSON.stringify({
      features: [{
        mmsi: 230000001,
        geometry: { type: 'Point', coordinates: [24.9, 60.15] },
        properties: { timestampExternal: Date.now() - 5000, sog: 8.5, cog: 90, heading: 90 },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://meri.digitraffic.fi/api/ais/v1/vessels')) {
    return new Response(JSON.stringify([
      { mmsi: 230000001, name: 'TEST VESSEL', shipType: 80, imo: 9000001, destination: 'HELSINKI' },
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://api.pelyr.com/v1/vessels')) {
    return new Response(JSON.stringify(pelyrPayload), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error(`unexpected upstream fetch in aisMultiSourceProxy test: ${u}`);
};

function mountMatches(mount, url) {
  if (mount === '/') return true;
  return url === mount || url.startsWith(`${mount}/`) || url.startsWith(`${mount}?`);
}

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
    request(urlPath, { localAddress = '127.0.0.1' } = {}) {
      return new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: urlPath, method: 'GET', localAddress, agent: false, headers: { connection: 'close' } },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const body = Buffer.concat(chunks).toString('utf8');
              let json = null;
              try { json = JSON.parse(body); } catch { /* non-JSON */ }
              resolve({ status: res.statusCode, headers: res.headers, body, json });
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

function resetEnv() {
  delete process.env.OPENWATERS_API_TOKEN;
  delete process.env.PELYR_API_KEY;
  delete process.env.PELYR_ENABLED;
  delete process.env.OPENWATERS_URL;
  delete process.env.OPENWATERS_BOUNDING_BOXES;
  delete process.env.AISSTREAM_BOUNDING_BOXES;
  process.env.GEV_CACHE_DIR = TEST_CACHE_DIR;
  viteConfig._resetAisLiveStateForTest();
  upstreamCalls = [];
  pelyrPayload = null;
}

test('keyless mode serves Digitraffic alone (Baltic Sea coverage note)', async () => {
  resetEnv();
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50');
    assert.equal(res.status, 200);
    assert.equal(res.json.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
    assert.equal(res.json.coverage.keyless, true);
    assert.equal(res.json.rows.length, 1);
    assert.equal(res.json.sources, undefined);
    assert.doesNotMatch(res.body, /AISStream/);

    const track = await h.request('/api/ais-live/track?mmsi=230000001');
    assert.equal(track.status, 200);
    assert.deepEqual(track.json.samples, []);
    assert.equal(track.json.keyless, true);
  } finally {
    await h.close();
    resetEnv();
  }
});

test('Open Waters configured + Open Waters unreachable still serves Digitraffic with both source regions', async () => {
  resetEnv();
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  // An invalid URL makes the ws constructor throw synchronously in the
  // adapter (no network, no real stream): the Open Waters source fails while
  // Digitraffic keeps serving.
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.30&lon=103.90');
    assert.equal(res.status, 200);
    const payload = res.json;
    assert.equal(payload.status, 'live');
    assert.equal(payload.rows.length, 1);
    assert.equal(payload.rows[0].mmsi, '230000001');
    assert.equal(payload.rows[0].source, 'digitraffic');
    assert.equal(payload.rows[0].sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
    assert.match(payload.sourceLabel, /Open Waters AIS/);
    assert.match(payload.sourceLabel, /Digitraffic Open AIS/);
    assert.doesNotMatch(res.body, /AISStream/);

    const sources = new Map(payload.sources.map((entry) => [entry.id, entry]));
    assert.equal(sources.get('digitraffic').status, 'live');
    assert.equal(sources.get('digitraffic').coverage, 'Baltic Sea');
    const ow = sources.get('openwaters');
    assert.notEqual(ow.status, 'live');
    assert.match(ow.coverage, /^Viewer 1\.30°N 103\.90°E/);
    assert.ok(ow.region.south <= 1.30 && ow.region.north >= 1.30);
    assert.ok(ow.region.west <= 103.90 && ow.region.east >= 103.90);
    assert.ok((ow.region.north - ow.region.south) * (ow.region.east - ow.region.west) <= 400);
    assert.match(ow.attribution, /Open Waters AIS \(https:\/\/openwaters\.io\/ais\/\)/);
    assert.match(ow.attribution, /NLOD/);
    assert.match(ow.attribution, /CC BY 4\.0/);
    assert.match(payload.attribution, /Open Waters AIS/);
    // No credential leaks into the payload.
    assert.doesNotMatch(res.body, /unit-test-openwaters-token/);

    const track = await h.request('/api/ais-live/track?mmsi=230000001');
    assert.equal(track.status, 200);
    assert.match(track.json.source, /Open Waters AIS/);
    assert.deepEqual(track.json.samples, []);
  } finally {
    await h.close();
    resetEnv();
  }
});

test('Pelyr stays disabled without PELYR_ENABLED and is skipped without a key', async () => {
  resetEnv();
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50');
    assert.equal(res.status, 200);
    assert.equal(res.json.sources.some((entry) => entry.id === 'pelyr'), false);
    assert.equal(upstreamCalls.some((call) => call.url.includes('pelyr.com')), false);

    // Flag on but key missing → Pelyr entry reports disabled (missing key), no fetch.
    process.env.PELYR_ENABLED = '1';
    viteConfig._resetAisLiveStateForTest();
    const res2 = await h.request('/api/ais-live?maxRows=50');
    assert.equal(res2.status, 200);
    const pelyrEntry = res2.json.sources.find((entry) => entry.id === 'pelyr');
    assert.ok(pelyrEntry, 'pelyr entry reported when opted in');
    assert.equal(pelyrEntry.status, 'disabled');
    assert.match(pelyrEntry.error, /PELYR_API_KEY is not set/);
    assert.equal(upstreamCalls.some((call) => call.url.includes('pelyr.com')), false);
  } finally {
    await h.close();
    resetEnv();
  }
});

test('Pelyr enabled merges minimal rows, de-duplicates by MMSI and caches the snapshot', async () => {
  resetEnv();
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  process.env.PELYR_ENABLED = '1';
  process.env.PELYR_API_KEY = 'unit-test-pelyr-key';
  const nowIso = new Date().toISOString();
  pelyrPayload = {
    generated_at: nowIso,
    count: 2,
    truncated: false,
    vessels: [
      {
        mmsi: 525024097,
        position: { lat: 1.0774, lon: 103.8978, sog: 0.2, cog: 360, heading: 511, ts: nowIso, license: '1', plausibility: 'high', flags: [] },
        static: { name: 'CAPITOL T2001', type: 80, imo: 9612345, dest: 'SINGAPORE', license: '100' },
      },
      {
        // Same MMSI as the Digitraffic row; this fix is newer → Pelyr wins.
        mmsi: 230000001,
        position: { lat: 60.152, lon: 24.905, sog: 9.1, cog: 91, heading: 92, ts: nowIso, license: '100' },
      },
    ],
  };
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.30&lon=103.90');
    assert.equal(res.status, 200);
    const payload = res.json;
    assert.equal(payload.rows.length, 2, 'duplicate MMSI collapsed into one row');
    const byMmsi = new Map(payload.rows.map((row) => [row.mmsi, row]));
    assert.equal(byMmsi.get('230000001').source, 'pelyr');
    assert.equal(byMmsi.get('230000001').speed, 9.1);
    assert.equal(byMmsi.get('525024097').source, 'pelyr');
    assert.equal(byMmsi.get('525024097').name, 'CAPITOL T2001');
    assert.equal(byMmsi.get('525024097').type, '80');
    // Only minimal map-display fields reach the browser from Pelyr.
    const pelyrRow = byMmsi.get('525024097');
    for (const banned of ['license', 'plausibility', 'flags', 'callsign', 'draught', 'h3_r10']) {
      assert.equal(banned in pelyrRow, false, `raw Pelyr field ${banned} leaked`);
    }
    assert.doesNotMatch(JSON.stringify(payload.rows), /unit-test-pelyr-key/);

    const pelyrEntry = payload.sources.find((entry) => entry.id === 'pelyr');
    assert.equal(pelyrEntry.status, 'live');
    assert.match(pelyrEntry.attribution, /AIS data from Pelyr \(pelyr\.com\), Pelyr Data Licence 2\.0/);
    assert.match(pelyrEntry.coverage, /^Viewer 1\.30°N 103\.90°E/);
    assert.match(payload.sourceLabel, /Pelyr AIS/);

    const pelyrCalls = upstreamCalls.filter((call) => call.url.startsWith('https://api.pelyr.com/v1/vessels'));
    assert.equal(pelyrCalls.length, 1);
    const called = new URL(pelyrCalls[0].url);
    assert.equal(called.searchParams.get('max'), '1000');
    assert.ok(called.searchParams.get('bbox'));
    assert.equal(pelyrCalls[0].headers.Authorization, 'Bearer unit-test-pelyr-key');
    assert.match(pelyrCalls[0].headers['User-Agent'], /^GodsEyeView\/0\.1 \(ais-proxy;/);

    // Second immediate request is served from the 30 s cache: no new Pelyr call
    // (Free plan: 2 REST requests/minute) and the entry stays live from cache.
    const res2 = await h.request('/api/ais-live?maxRows=50&lat=1.30&lon=103.90');
    assert.equal(res2.status, 200);
    assert.equal(upstreamCalls.filter((call) => call.url.startsWith('https://api.pelyr.com/v1/vessels')).length, 1);
    const pelyrEntry2 = res2.json.sources.find((entry) => entry.id === 'pelyr');
    assert.equal(pelyrEntry2.status, 'live');
    assert.equal(res2.json.rows.length, 2);
  } finally {
    await h.close();
    resetEnv();
  }
});

test.after(() => {
  globalThis.fetch = realFetch;
});
