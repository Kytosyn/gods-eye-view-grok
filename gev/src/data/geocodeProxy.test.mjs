// HTTP-level contract tests for the keyless public geocoder proxy
// (gev/src/data/geocodeProxy.js — served by Vite dev/preview and the production
// Nitro /api bridge). Deterministic: the real handler runs behind a node:http
// server, the upstream fetch is stubbed and counted, and the clock is injectable.
// No live network.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createGeocodeProxy } from './geocodeProxy.js';

const GEOCODE_CACHE_MS = 10 * 60_000;
const GEOCODE_STALE_MS = 6 * 60 * 60_000;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function nominatimRows(count = 5) {
  return Array.from({ length: count }, (_, i) => ({
    lat: String(48.85 + i * 0.01),
    lon: String(2.35 + i * 0.01),
    display_name: `Place ${i + 1}, Testland`,
    name: `Place ${i + 1}`,
    category: 'place',
    type: 'city',
    addresstype: 'city',
    place_rank: 8,
    importance: 0.5,
    osm_type: 'node',
    osm_id: 1000 + i,
    boundingbox: [String(48.8 + i * 0.01), String(48.9 + i * 0.01), '2.3', '2.4'],
  }));
}

const REVERSE_FIXTURE = {
  lat: '35.6768601',
  lon: '139.7638947',
  display_name: 'Tokyo, Japan',
  name: 'Tokyo',
  address: { city: 'Tokyo', state: 'Tokyo', country: 'Japan', country_code: 'jp' },
  category: 'boundary',
  type: 'administrative',
};

/** Fetch stub routing by upstream host/path; records every upstream call. */
function stubUpstream({
  search = () => jsonResponse(nominatimRows(5)),
  reverse = () => jsonResponse(REVERSE_FIXTURE),
  photon = () => jsonResponse({ features: [] }),
  photonReverse = () => jsonResponse({ features: [] }),
  overpass = () => jsonResponse({ elements: [] }),
} = {}) {
  const calls = [];
  const impl = async (url, init) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith('https://nominatim.openstreetmap.org/search')) return search(u, calls);
    if (u.startsWith('https://nominatim.openstreetmap.org/reverse')) return reverse(u, calls);
    if (u.startsWith('https://photon.komoot.io/api/')) return photon(u, calls);
    if (u.startsWith('https://photon.komoot.io/reverse')) return photonReverse(u, calls);
    if (u.includes('/api/interpreter')) return overpass(u, calls);
    throw new Error(`unexpected upstream: ${u}`);
  };
  return { impl, calls };
}

/**
 * Mount the plugin's connect handler at /api/geocode behind a real HTTP server.
 * The mount strips the /api/geocode prefix the same way connect does.
 */
async function startProxy(options = {}) {
  const proxy = createGeocodeProxy(options);
  let handler = null;
  proxy.configureServer({
    middlewares: {
      use(path, fn) {
        assert.equal(path, '/api/geocode');
        handler = fn;
      },
    },
  });
  assert.ok(handler, 'geocode handler was not registered');

  let received = 0;
  const server = http.createServer((req, res) => {
    received += 1;
    const prefix = '/api/geocode';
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
    base,
    get received() { return received; },
    async request(path, init) {
      const response = await fetch(`${base}${path}`, init);
      const text = await response.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = text; }
      return { status: response.status, headers: response.headers, body };
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function waitFor(condition, timeoutMs = 3000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function withQuietWarn(fn) {
  const original = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = original;
  }
}

// --- 1. Forward input validation ---

test('GET /api/geocode without q, or with blank/whitespace/control-char q, returns 400 JSON and never fetches upstream', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    for (const qs of ['', '?q=', '?q=%20%20%09', '?q=%00%01%7f', '?q=%0a%0d%20', '?limit=5', '?query=%20']) {
      const r = await h.request(`/api/geocode${qs}`);
      assert.equal(r.status, 400, `status for ${qs}`);
      assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(typeof r.body.error, 'string', `error string for ${qs}`);
      assert.deepEqual(r.body.results, []);
    }
    assert.equal(calls.length, 0, 'no upstream fetch for invalid q');
  } finally {
    await h.close();
  }
});

// --- 2. Method contract ---

test('POST and PUT /api/geocode return 405 JSON', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    for (const method of ['POST', 'PUT']) {
      const r = await h.request('/api/geocode?q=Paris', { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(r.body.error, 'Method Not Allowed');
    }
    assert.equal(calls.length, 0);
  } finally {
    await h.close();
  }
});

// --- 3. Reverse input validation ---

test('GET /api/geocode/reverse rejects missing, non-numeric and out-of-range lat/lon with 400 JSON', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    const bad = [
      '',
      '?lat=10',
      '?lon=10',
      '?lat=&lon=10',
      '?lat=abc&lon=10',
      '?lat=10&lon=xyz',
      '?lat=91&lon=0',
      '?lat=0&lon=-181',
      '?lat=-90.1&lon=0',
    ];
    for (const qs of bad) {
      const r = await h.request(`/api/geocode/reverse${qs}`);
      assert.equal(r.status, 400, `status for reverse${qs}`);
      assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(typeof r.body.error, 'string');
    }
    assert.equal(calls.length, 0, 'no upstream fetch for invalid reverse params');
  } finally {
    await h.close();
  }
});

// --- 4. Forward MISS then HIT ---

test('forward search MISS then HIT inside the TTL serves the cache with X-Geocode-Cache: HIT and no second upstream fetch', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    const first = await h.request('/api/geocode?q=Paris');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(first.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(first.body.query, 'Paris');
    assert.equal(first.body.provider, 'nominatim');
    assert.equal(first.body.results.length, 5);
    assert.equal(typeof first.body.attribution, 'string');
    assert.equal(typeof first.body.fetchedAt, 'number');
    assert.equal(calls.length, 1);

    const second = await h.request('/api/geocode?q=Paris');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-geocode-cache'), 'HIT');
    assert.equal(second.headers.get('cache-control'), 'public, max-age=300');
    assert.deepEqual(second.body.results, first.body.results);
    assert.equal(calls.length, 1, 'HIT must not call upstream again');
  } finally {
    await h.close();
  }
});

// --- 5. Concurrent identical queries coalesce ---

test('concurrent identical forward queries coalesce into one upstream fetch; the later response is INFLIGHT', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { impl, calls } = stubUpstream({
    search: async () => {
      await gate;
      return jsonResponse(nominatimRows(2));
    },
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const pending = [
      h.request('/api/geocode?q=Berlin'),
      h.request('/api/geocode?q=Berlin'),
    ];
    await waitFor(() => h.received === 2);
    // Give the handler a tick to enter the coalesced in-flight request.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(calls.length, 1, 'only one upstream fetch should be in flight');
    release();
    const responses = await Promise.all(pending);
    for (const r of responses) {
      assert.equal(r.status, 200);
      assert.equal(r.body.query, 'Berlin');
      assert.equal(r.body.results.length, 2);
    }
    assert.deepEqual(
      responses.map((r) => r.headers.get('x-geocode-cache')).sort(),
      ['INFLIGHT', 'MISS'],
    );
    assert.equal(calls.length, 1, 'coalesced queries share one upstream fetch');
  } finally {
    release();
    await h.close();
  }
});

// --- 6. Upstream failure: 503 vs STALE ---

test('upstream failure with no cache entry returns 503 JSON with results: []', async () => {
  const down = async () => { throw new Error('upstream down'); };
  const { impl, calls } = stubUpstream({ search: down, photon: down });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await withQuietWarn(() => h.request('/api/geocode?q=Nowhere'));
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.deepEqual(r.body.results, []);
    assert.equal(typeof r.body.error, 'string');
    assert.equal(calls.length, 2, 'nominatim then photon were both attempted');
  } finally {
    await h.close();
  }
});

test('upstream failure with a stale cache entry returns 200 stale:true and X-Geocode-Cache: STALE, then 503 past the stale window', async () => {
  let clock = 1_700_000_000_000;
  let failing = false;
  const search = () => {
    if (failing) throw new Error('upstream down');
    return jsonResponse(nominatimRows(3));
  };
  const photon = () => {
    if (failing) throw new Error('upstream down');
    return jsonResponse({ features: [] });
  };
  const { impl, calls } = stubUpstream({ search, photon });
  const h = await startProxy({ fetchImpl: impl, now: () => clock });
  try {
    const warm = await h.request('/api/geocode?q=StaleCity');
    assert.equal(warm.status, 200);
    assert.equal(warm.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(calls.length, 1);

    // Advance past the fresh TTL (10 min) but inside the 6 h stale window.
    clock += GEOCODE_CACHE_MS + 1;
    failing = true;
    const stale = await withQuietWarn(() => h.request('/api/geocode?q=StaleCity'));
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('x-geocode-cache'), 'STALE');
    assert.equal(stale.body.stale, true);
    assert.equal(stale.body.results.length, 3);
    assert.equal(calls.length, 3, 'stale path still attempted nominatim + photon');

    // Past the stale window the failure surfaces as 503.
    clock += GEOCODE_STALE_MS;
    const gone = await withQuietWarn(() => h.request('/api/geocode?q=StaleCity'));
    assert.equal(gone.status, 503);
    assert.deepEqual(gone.body.results, []);
  } finally {
    await h.close();
  }
});

test('a reachable upstream with zero matches returns 200 results: [] (not 503) and is not cached', async () => {
  const { impl, calls } = stubUpstream({
    search: () => jsonResponse([]),
    photon: () => jsonResponse({ features: [] }),
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const first = await h.request('/api/geocode?q=Atlantis');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-geocode-cache'), 'MISS');
    assert.deepEqual(first.body.results, []);
    assert.equal(first.body.provider, null);
    assert.equal(calls.length, 2);

    const second = await h.request('/api/geocode?q=Atlantis');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(calls.length, 4, 'empty results are not cached');
  } finally {
    await h.close();
  }
});

// --- 7. Limit clamping ---

test('invalid limit is clamped: limit=0 returns 1 result, limit=500 returns at most 5', async () => {
  const { impl, calls } = stubUpstream({ search: () => jsonResponse(nominatimRows(8)) });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const zero = await h.request('/api/geocode?q=ClampTown&limit=0');
    assert.equal(zero.status, 200);
    assert.equal(zero.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(zero.body.results.length, 1);

    const huge = await h.request('/api/geocode?q=ClampTown&limit=500');
    assert.equal(huge.status, 200);
    assert.equal(huge.headers.get('x-geocode-cache'), 'HIT');
    assert.ok(huge.body.results.length >= 2 && huge.body.results.length <= 5,
      `expected 2..5 results, got ${huge.body.results.length}`);

    const three = await h.request('/api/geocode?q=ClampTown&limit=3');
    assert.equal(three.body.results.length, 3);

    const garbage = await h.request('/api/geocode?q=ClampTown&limit=abc');
    assert.equal(garbage.body.results.length, 5, 'non-numeric limit falls back to 5');

    assert.equal(calls.length, 1, 'limit changes reuse the same cache entry');
  } finally {
    await h.close();
  }
});

// --- 8. Per-client rate limit ---

test('exceeding the per-client rate limit returns 429 JSON with Retry-After: 10 and no upstream fetch', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl, rateLimit: { windowMs: 60_000, max: 2, globalMax: 100 } });
  try {
    assert.equal((await h.request('/api/geocode?q=One')).status, 200);
    assert.equal((await h.request('/api/geocode?q=Two')).status, 200);
    const limited = await h.request('/api/geocode?q=Three');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '10');
    assert.equal(limited.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(typeof limited.body.error, 'string');
    assert.deepEqual(limited.body.results, []);
    assert.equal(calls.length, 2, 'the rate-limited request never reached upstream');

    // Method check runs before the limiter: a non-GET is still 405, not 429.
    const post = await h.request('/api/geocode?q=Four', { method: 'POST' });
    assert.equal(post.status, 405);
  } finally {
    await h.close();
  }
});

// --- 9. Cache-key normalisation ---

test('forward cache key lowercases the query and applies whitespace normalisation', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    const first = await h.request('/api/geocode?q=Kyoto');
    assert.equal(first.headers.get('x-geocode-cache'), 'MISS');
    const upper = await h.request('/api/geocode?q=KYOTO');
    assert.equal(upper.headers.get('x-geocode-cache'), 'HIT');
    const padded = await h.request('/api/geocode?q=%20%20kyoto%20%20');
    assert.equal(padded.headers.get('x-geocode-cache'), 'HIT');
    assert.equal(calls.length, 1, 'case/whitespace variants share one cache entry');
  } finally {
    await h.close();
  }
});

test('forward cache key includes the 2-decimal view bias: same query with a different bias is a separate entry', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    const noBias = await h.request('/api/geocode?q=Springfield');
    assert.equal(noBias.headers.get('x-geocode-cache'), 'MISS');
    const biasA = await h.request('/api/geocode?q=Springfield&lat=39.8&lon=-89.6');
    assert.equal(biasA.headers.get('x-geocode-cache'), 'MISS', 'bias is part of the cache key');
    assert.equal(biasA.status, 200);
    assert.equal(calls.length, 2);

    // Coordinates that round to the same 2 decimals (39.80,-89.60) HIT.
    const rounded = await h.request('/api/geocode?q=Springfield&lat=39.801&lon=-89.599');
    assert.equal(rounded.headers.get('x-geocode-cache'), 'HIT');
    assert.equal(calls.length, 2);

    // A different bias is a separate entry (MISS + new upstream fetch).
    const biasB = await h.request('/api/geocode?q=Springfield&lat=42.1&lon=-72.5');
    assert.equal(biasB.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(calls.length, 3);

    // Non-numeric or out-of-range bias is ignored, so it matches the no-bias key.
    const ignored = await h.request('/api/geocode?q=Springfield&lat=abc&lon=999');
    assert.equal(ignored.headers.get('x-geocode-cache'), 'HIT');
    assert.equal(calls.length, 3);
  } finally {
    await h.close();
  }
});

test('reverse cache key rounds lat/lon to 4 decimals', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    const first = await h.request('/api/geocode/reverse?lat=35.676861&lon=139.763894');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(first.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(first.body.label, 'Tokyo, Japan');
    assert.equal(first.body.provider, 'nominatim');
    assert.equal(calls.length, 1);

    // Differences beyond the 4th decimal round to the same cache key → HIT.
    const rounded = await h.request('/api/geocode/reverse?lat=35.676862&lon=139.763893');
    assert.equal(rounded.headers.get('x-geocode-cache'), 'HIT');
    assert.equal(calls.length, 1);

    // A different 4th decimal is a separate entry.
    const other = await h.request('/api/geocode/reverse?lat=35.6771&lon=139.7639');
    assert.equal(other.headers.get('x-geocode-cache'), 'MISS');
    assert.equal(calls.length, 2);
  } finally {
    await h.close();
  }
});

test('reverse upstream failure with no cache returns 503 JSON', async () => {
  const down = async () => { throw new Error('upstream down'); };
  const { impl, calls } = stubUpstream({ reverse: down, photonReverse: down });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const failed = await withQuietWarn(() => h.request('/api/geocode/reverse?lat=1&lon=2'));
    assert.equal(failed.status, 503);
    assert.equal(typeof failed.body.error, 'string');
    assert.equal(calls.length, 2, 'nominatim reverse then photon reverse were attempted');
  } finally {
    await h.close();
  }
});
