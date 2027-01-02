// HTTP-level contract tests for the CelesTrak TLE proxy
// (gev/src/data/celestrakProxy.js — served by Vite dev/preview and the
// production Nitro /api bridge). Deterministic: the real handler runs behind a
// node:http server, upstream fetch is stubbed and counted, the clock is
// injectable and the disk cache lives in a throwaway temp dir. No live network.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createCelestrakProxy,
  DEGRADED_CACHE_CONTROL,
  LIVE_CACHE_CONTROL,
  TLE_TTL_MS,
  TLE_UPSTREAM_USER_AGENT,
} from './celestrakProxy.js';
import { TLE_FALLBACK_SNAPSHOT, TLE_FALLBACK_TLES } from './tleFallbackBundle.js';

const FIXTURE_TLE = [
  'ISS (ZARYA)',
  '1 25544U 98067A   26365.50506069  .00007745  00000+0  14311-3 0  9990',
  '2 25544  51.6402 208.5137 0003569  42.9123  55.1013 15.50377579430918',
].join('\n') + '\n';

function textResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/plain' } });
}

/** CelesTrak's per-IP 2-hour GP throttle 403 body (wrapped at ~70 columns, like the real response). */
function throttleBody(group, lastDownload = '2026-12-31 20:46:52') {
  return 'GP data has not updated since your last successful\r\n'
    + `download of GROUP=${group} at ${lastDownload} UTC.\r\n`
    + 'Data is updated once every 2 hours.\n';
}

/** Fetch stub routing by the upstream GROUP param; records every call. */
function stubUpstream(handler) {
  const calls = [];
  const impl = async (url, init) => {
    const parsed = new URL(String(url));
    const group = parsed.searchParams.get('GROUP');
    calls.push({
      group,
      url: String(url),
      userAgent: init?.headers?.['User-Agent'] || init?.headers?.['user-agent'] || null,
    });
    return handler(group, calls);
  };
  return { impl, calls };
}

const quietLog = { warn() {} };

/**
 * Mount the plugin's connect handler at /api/celestrak behind a real HTTP
 * server. The mount strips the /api/celestrak prefix the same way connect does.
 */
async function startProxy(options = {}) {
  const cacheDir = options.cacheDir || await fsp.mkdtemp(path.join(os.tmpdir(), 'gev-tle-test-'));
  const proxy = createCelestrakProxy({ log: quietLog, ...options, cacheDir });
  let handler = null;
  proxy.configureServer({
    middlewares: {
      use(mountPath, fn) {
        assert.equal(mountPath, '/api/celestrak');
        handler = fn;
      },
    },
  });
  assert.ok(handler, 'celestrak handler was not registered');

  const server = http.createServer((req, res) => {
    const prefix = '/api/celestrak';
    if (req.url === prefix || req.url.startsWith(`${prefix}?`) || req.url.startsWith(`${prefix}/`)) {
      let rest = req.url.slice(prefix.length);
      if (!rest.startsWith('/')) rest = `/${rest}`;
      req.url = rest;
      Promise.resolve(handler(req, res)).catch((err) => {
        res.statusCode = 500;
        res.end(String(err));
      });
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    cacheDir,
    async request(urlPath) {
      const response = await fetch(`${base}${urlPath}`);
      return {
        status: response.status,
        headers: response.headers,
        text: await response.text(),
      };
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await fsp.rm(cacheDir, { recursive: true, force: true });
    },
  };
}

// --- 1. normal path + edge Cache-Control ---

test('normal refresh: 200 MISS with Cache-Control s-maxage, then HIT with no second upstream fetch', async () => {
  const { impl, calls } = stubUpstream((group) => textResponse(FIXTURE_TLE));
  const h = await startProxy({ fetchImpl: impl });
  try {
    const miss = await h.request('/api/celestrak/stations');
    assert.equal(miss.status, 200);
    assert.equal(miss.headers.get('x-tle-cache'), 'MISS');
    assert.equal(miss.headers.get('content-type'), 'text/plain; charset=utf-8');
    const cacheControl = miss.headers.get('cache-control');
    assert.equal(cacheControl, LIVE_CACHE_CONTROL);
    assert.match(cacheControl, /^public, max-age=\d+, s-maxage=21600, stale-while-revalidate=\d+$/);
    assert.equal(miss.text, FIXTURE_TLE);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].group, 'stations');
    assert.equal(
      calls[0].userAgent,
      TLE_UPSTREAM_USER_AGENT,
      'CelesTrak requests carry the descriptive Kytosyn outbound User-Agent',
    );
    assert.match(
      calls[0].userAgent,
      /^GodsEyeView\/0\.1 \(celestrak-proxy; \+https:\/\/github\.com\/Kytosyn\/gods-eye-view-grok\)$/,
    );

    const hit = await h.request('/api/celestrak/stations');
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get('x-tle-cache'), 'HIT');
    assert.equal(hit.headers.get('cache-control'), LIVE_CACHE_CONTROL);
    assert.equal(hit.text, FIXTURE_TLE);
    assert.equal(calls.length, 1, 'HIT must not refetch upstream');
  } finally {
    await h.close();
  }
});

test('disk cache persists across instances: a second proxy on the same cache dir serves HIT with no upstream call', async () => {
  const { impl, calls } = stubUpstream(() => textResponse(FIXTURE_TLE));
  const first = await startProxy({ fetchImpl: impl });
  let second = null;
  try {
    const warm = await first.request('/api/celestrak/gps-ops');
    assert.equal(warm.headers.get('x-tle-cache'), 'MISS');
    assert.equal(calls.length, 1);

    second = await startProxy({ fetchImpl: impl, cacheDir: first.cacheDir });
    const hit = await second.request('/api/celestrak/gps-ops');
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get('x-tle-cache'), 'HIT');
    assert.equal(hit.text, FIXTURE_TLE);
    assert.equal(calls.length, 1, 'disk cache hit must not refetch upstream');
  } finally {
    if (second) await second.close();
    await first.close();
  }
});

// --- 2. bundled snapshot fallback ---

test('throttled 403 with no cache → 200 BUNDLED-FALLBACK with x-tle-snapshot and the bundled TLEs', async () => {
  const { impl, calls } = stubUpstream((group) => textResponse(throttleBody(group), 403));
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/celestrak/stations');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-tle-cache'), 'BUNDLED-FALLBACK');
    assert.equal(r.headers.get('x-tle-snapshot'), TLE_FALLBACK_SNAPSHOT.fetched_at);
    assert.equal(r.headers.get('cache-control'), DEGRADED_CACHE_CONTROL);
    assert.match(r.headers.get('cache-control'), /s-maxage=600/);
    assert.equal(r.text, TLE_FALLBACK_TLES.stations);
    assert.match(r.text, /^1 /m);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].group, 'stations');
    // Honest age of the snapshot (snapshot fetched_at is 2026-12-31T23:49:13Z;
    // real clock here) — the browser renders this as "snapshot … old".
    const age = Number(r.headers.get('x-tle-age-seconds'));
    assert.ok(Number.isInteger(age) && age > 0, `x-tle-age-seconds must be a positive integer, got ${age}`);
  } finally {
    await h.close();
  }
});

test('degraded 200s carry an honest age header: BUNDLED-FALLBACK from the snapshot fetched_at, STALE-ERROR from the cache entry', async () => {
  const fetchedMs = Date.parse(TLE_FALLBACK_SNAPSHOT.fetched_at);
  let clock = fetchedMs + 9000_000;
  let mode = 'throttle';
  const { impl } = stubUpstream((group) => (
    mode === 'ok' ? textResponse(FIXTURE_TLE) : textResponse(throttleBody(group, '2026-12-31 23:40:00'), 403)
  ));
  const h = await startProxy({ fetchImpl: impl, now: () => clock });
  try {
    const bundled = await h.request('/api/celestrak/stations');
    assert.equal(bundled.status, 200);
    assert.equal(bundled.headers.get('x-tle-cache'), 'BUNDLED-FALLBACK');
    assert.equal(bundled.headers.get('x-tle-snapshot'), TLE_FALLBACK_SNAPSHOT.fetched_at);
    assert.equal(bundled.headers.get('x-tle-age-seconds'), '9000', 'age = now − snapshot fetched_at');
    assert.equal(bundled.headers.get('cache-control'), DEGRADED_CACHE_CONTROL);

    mode = 'ok';
    const warm = await h.request('/api/celestrak/visual');
    assert.equal(warm.headers.get('x-tle-cache'), 'MISS');
    assert.equal(warm.headers.get('x-tle-age-seconds'), null, 'live TLEs carry no age header');

    mode = 'throttle';
    clock += TLE_TTL_MS + 60_000;
    const stale = await h.request('/api/celestrak/visual');
    assert.equal(stale.headers.get('x-tle-cache'), 'STALE-ERROR');
    assert.equal(stale.headers.get('x-tle-age-seconds'), String(TLE_TTL_MS / 1000 + 60));
    assert.equal(stale.headers.get('x-tle-snapshot'), null, 'a stale cache entry is not the bundled snapshot');
  } finally {
    await h.close();
  }
});

test('throttled 403 backs the group off instead of retrying: requests inside the 2 h window serve the snapshot, after it upstream is tried again', async () => {
  let clock = Date.parse('2026-12-31T22:00:00Z');
  let upstreamOk = false;
  const { impl, calls } = stubUpstream((group) => (
    upstreamOk
      ? textResponse(FIXTURE_TLE)
      : textResponse(throttleBody(group, '2026-12-31 20:46:52'), 403)
  ));
  const h = await startProxy({ fetchImpl: impl, now: () => clock });
  try {
    const first = await h.request('/api/celestrak/geo');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-tle-cache'), 'BUNDLED-FALLBACK');
    assert.equal(first.headers.get('x-tle-snapshot'), TLE_FALLBACK_SNAPSHOT.fetched_at);
    assert.equal(calls.length, 1);

    // Backoff window: last download 20:46:52 + 2 h + 1 min = 22:47:52 UTC.
    clock += 10 * 60_000;
    const second = await h.request('/api/celestrak/geo');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-tle-cache'), 'BUNDLED-FALLBACK');
    assert.equal(calls.length, 1, 'no upstream retry while the throttle backoff is active');

    upstreamOk = true;
    clock = Date.parse('2026-12-31T22:48:30Z');
    const third = await h.request('/api/celestrak/geo');
    assert.equal(third.status, 200);
    assert.equal(third.headers.get('x-tle-cache'), 'MISS');
    assert.equal(third.text, FIXTURE_TLE);
    assert.equal(calls.length, 2, 'upstream is retried once the backoff expires');
  } finally {
    await h.close();
  }
});

test('non-throttle upstream failure (HTTP 500) with no cache still serves the bundled snapshot', async () => {
  const { impl } = stubUpstream(() => textResponse('<html>server error</html>', 500));
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/celestrak/visual');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-tle-cache'), 'BUNDLED-FALLBACK');
    assert.equal(r.headers.get('x-tle-snapshot'), TLE_FALLBACK_SNAPSHOT.fetched_at);
    assert.equal(r.text, TLE_FALLBACK_TLES.visual);
  } finally {
    await h.close();
  }
});

// --- 3. stale cache beats the snapshot ---

test('throttled 403 with a stale cache entry → 200 STALE-ERROR serving the cached TLEs', async () => {
  let clock = Date.parse('2027-01-01T00:00:00Z');
  let mode = 'ok';
  const { impl } = stubUpstream((group) => (
    mode === 'ok'
      ? textResponse(FIXTURE_TLE)
      : textResponse(throttleBody(group, '2026-12-31 23:59:00'), 403)
  ));
  const h = await startProxy({ fetchImpl: impl, now: () => clock });
  try {
    const warm = await h.request('/api/celestrak/visual');
    assert.equal(warm.headers.get('x-tle-cache'), 'MISS');

    mode = 'throttle';
    clock += TLE_TTL_MS + 60_000;
    const stale = await h.request('/api/celestrak/visual');
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('x-tle-cache'), 'STALE-ERROR');
    assert.equal(stale.headers.get('cache-control'), DEGRADED_CACHE_CONTROL);
    assert.equal(stale.text, FIXTURE_TLE);
    assert.notEqual(stale.text, TLE_FALLBACK_TLES.visual);
  } finally {
    await h.close();
  }
});

// --- 4. honest 502 when nothing is available ---

test('throttled 403 for an unbundled group (starlink) with no cache → 502, x-tle-cache NONE, honest message', async () => {
  const { impl, calls } = stubUpstream((group) => textResponse(throttleBody(group, '2026-12-31 21:50:06'), 403));
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/celestrak/starlink');
    assert.equal(r.status, 502);
    assert.equal(r.headers.get('x-tle-cache'), 'NONE');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-tle-snapshot'), null);
    assert.match(r.text, /throttled and no cache or bundled snapshot available for group "starlink"/);
    assert.equal(TLE_FALLBACK_TLES.starlink, undefined, 'dense starlink must not be bundled');
    assert.equal(calls.length, 1);
  } finally {
    await h.close();
  }
});

test('unknown group with a plain 403 and no snapshot → 502 and no upstream retry during the backoff', async () => {
  let clock = Date.parse('2027-01-01T00:00:00Z');
  const { impl, calls } = stubUpstream(() => textResponse('Forbidden', 403));
  const h = await startProxy({ fetchImpl: impl, now: () => clock });
  try {
    const r = await h.request('/api/celestrak/active');
    assert.equal(r.status, 502);
    assert.equal(r.headers.get('x-tle-cache'), 'NONE');
    assert.match(r.text, /fetch failed and no cache or bundled snapshot available for group "active"/);
    assert.equal(calls.length, 1);

    // A non-throttle failure has no backoff: the next request tries upstream again.
    clock += 60_000;
    const again = await h.request('/api/celestrak/active');
    assert.equal(again.status, 502);
    assert.equal(calls.length, 2);
  } finally {
    await h.close();
  }
});

// --- 5. input validation ---

test('invalid group names return 400 and never fetch upstream', async () => {
  const { impl, calls } = stubUpstream(() => textResponse(FIXTURE_TLE));
  const h = await startProxy({ fetchImpl: impl });
  try {
    for (const bad of ['/api/celestrak/', '/api/celestrak/bad_group', '/api/celestrak/..%2fetc', '/api/celestrak/stations%20x']) {
      const r = await h.request(bad);
      assert.equal(r.status, 400, `status for ${bad}`);
      assert.equal(r.text, 'invalid group');
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
    assert.equal(calls.length, 0, 'invalid group must not fetch upstream');
  } finally {
    await h.close();
  }
});
