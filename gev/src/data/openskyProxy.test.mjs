// @ts-nocheck
/**
 * Deterministic HTTP-contract tests for the keyless /api/opensky proxy and the
 * Overpass mirror fan-out (card t_6780f410: OpenSky 502 on Vercel production,
 * Overpass 406 from a declining mirror).
 *
 * The real handlers run behind gev/connect-adapter.mjs (the Nitro production
 * bridge), globalThis.fetch is stubbed, and the OpenSky/fallback timeouts are
 * env-clamped down so a "stalled upstream" test finishes in ~150 ms. No live
 * network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Cache root + time budget + credentials must be set BEFORE vite.config.js is
// imported: the cache path is resolved at plugin construction.
process.env.GEV_CACHE_DIR = mkdtempSync(path.join(os.tmpdir(), 'gev-opensky-test-'));
process.env.GEV_OPENSKY_TIMEOUT_MS = '150';
process.env.GEV_ADSBLOL_FALLBACK_TIMEOUT_MS = '120';
process.env.GEV_OPENSKY_BACKOFF_MS = '5000';
delete process.env.OPENSKY_AUTH_MODE;
delete process.env.OPENSKY_USERNAME;
delete process.env.OPENSKY_PASSWORD;
delete process.env.OPENSKY_CLIENT_ID;
delete process.env.OPENSKY_CLIENT_SECRET;

const { dispatchGevProxy } = await import('../../connect-adapter.mjs');
const { _resetOpenSkyProxyStateForTest, fetchOverpassPayload } = await import('../../vite.config.js');
const { userAgent } = await import('./outboundIdentity.js');

const realFetch = globalThis.fetch;

function withFetch(stub, run) {
  globalThis.fetch = stub;
  return Promise.resolve().then(run).finally(() => {
    globalThis.fetch = realFetch;
  });
}

/**
 * A fetch stub that never answers until its AbortSignal fires (stalled
 * upstream). AbortSignal.timeout() timers are unref'd, so a plain listener can
 * be starved when nothing else keeps the event loop alive (CI Node 22) — hold a
 * ref'd timer until the signal aborts, then reject with its reason.
 */
function stallUntilAbort(url, init = {}) {
  return new Promise((resolve, reject) => {
    const signal = init.signal;
    if (!signal) return; // deliberately never settles — the handler must bound it
    const keepAlive = setInterval(() => {}, 25);
    const rejectWith = () => {
      clearInterval(keepAlive);
      reject(signal.reason ?? new Error('aborted'));
    };
    if (signal.aborted) return rejectWith();
    signal.addEventListener('abort', rejectWith, { once: true });
  });
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const OPEN_SKY_OK = {
  time: Math.floor(Date.now() / 1000),
  states: [
    ['3c6444', 'DLH123 ', 'Germany', 0, 0, 13.405, 52.52, 9753.6, false, 226.0, 88, 0, null, 10000, '1000', false, 0],
    ['a1b2c3', 'UAL456 ', 'United States', 0, 0, -73.78, 40.64, 10000, false, 230, 270, 0, null, 10300, '2000', false, 0],
  ],
};

const ADSB_LOL_REGIONAL = {
  now: Math.floor(Date.now() / 1000),
  ac: [
    { hex: '3c6444', flight: 'DLH123', lat: 52.52, lon: 13.405, alt_baro: 32000, gs: 440, track: 88, seen: 1, seen_pos: 1, category: 'A3' },
  ],
};

/** Call /api/opensky through the production connect adapter. */
function probeOpenSky(query = '') {
  return dispatchGevProxy(new Request(`https://gods-eye.test/api/opensky${query}`, { method: 'GET' }));
}

test('healthy OpenSky fetch sends identifying User-Agent + Accept and returns states', async () => {
  _resetOpenSkyProxyStateForTest();
  const calls = [];
  const stub = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {}, hasSignal: init.signal instanceof AbortSignal });
    return jsonResponse(OPEN_SKY_OK);
  };
  const res = await withFetch(stub, () => probeOpenSky());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.states.length, 2);
  assert.equal(res.headers.get('x-opensky-auth-mode-used'), 'anon');
  assert.equal(res.headers.get('x-opensky-cache'), 'MISS');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/opensky-network\.org\/api\/states\/all\?extended=1$/);
  assert.equal(calls[0].hasSignal, true, 'OpenSky fetch must carry a bound AbortSignal');
  const sent = calls[0].headers;
  assert.equal(sent.Accept, 'application/json');
  assert.match(sent['User-Agent'], /^GodsEyeView\/0\.1 \(opensky-proxy; \+https:\/\/github\.com\/Kytosyn\/gods-eye-view-grok\)$/);
  assert.doesNotMatch(sent['User-Agent'], /bilawalsidhu/i, 'never impersonate the upstream author project');
});

test('stalled OpenSky + stalled regional fallback answers a labelled 503 degraded payload, not an opaque 502', async () => {
  _resetOpenSkyProxyStateForTest();
  const started = Date.now();
  const res = await withFetch(stallUntilAbort, () => probeOpenSky());
  const elapsed = Date.now() - started;
  assert.equal(res.status, 503);
  assert.ok(elapsed < 2000, `handler must be bounded by the timeout (took ${elapsed} ms)`);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(res.headers.get('x-opensky-auth-reason'), 'upstream_timeout');
  assert.equal(res.headers.get('x-opensky-auth-mode-used'), 'anon');
  assert.equal(res.headers.get('x-flight-degraded'), 'upstream-unavailable');
  assert.equal(res.headers.get('x-flight-source'), 'none');
  assert.equal(res.headers.get('retry-after'), '5');
  assert.equal(res.headers.get('x-opensky-retry-after-seconds'), '5');
  const body = await res.json();
  assert.equal(body.degraded, true);
  assert.equal(body.reason, 'upstream_timeout');
  assert.match(body.error, /^Aircraft upstream unavailable: OpenSky Network did not answer within 0\.2 s/);
  assert.deepEqual(body.sources, ['OpenSky Network', 'adsb.lol regional fallback']);
});

test('stalled OpenSky fetch with lat/lon serves the labelled adsb.lol regional snapshot, then backs off the primary', async () => {
  _resetOpenSkyProxyStateForTest();
  const openSkyCalls = [];
  const adsbCalls = [];
  const stub = async (url, init = {}) => {
    const raw = String(url);
    if (raw.startsWith('https://opensky-network.org/')) {
      openSkyCalls.push(raw);
      return stallUntilAbort(raw, init);
    }
    if (raw.startsWith('https://api.adsb.lol/v2/lat/')) {
      adsbCalls.push({ url: raw, headers: init.headers || {} });
      return jsonResponse(ADSB_LOL_REGIONAL);
    }
    throw new Error(`unexpected upstream ${raw}`);
  };

  const first = await withFetch(stub, () => probeOpenSky('?lat=52.5200&lon=13.4050'));
  assert.equal(first.status, 200);
  const body = await first.json();
  assert.equal(body.states.length, 1);
  assert.equal(first.headers.get('x-flight-source'), 'adsb.lol');
  assert.match(first.headers.get('x-flight-coverage'), /250nm regional around 52\.5,13\.5/);
  assert.equal(first.headers.get('x-opensky-auth-mode-used'), 'adsblol-regional');
  assert.equal(first.headers.get('x-opensky-auth-reason'), 'upstream_timeout');
  assert.equal(adsbCalls.length, 1);
  assert.equal(adsbCalls[0].headers.Accept, 'application/json');

  // Transport backoff: the next request must NOT stall on OpenSky again — it
  // goes straight to the labelled regional snapshot (cache HIT).
  const second = await withFetch(stub, () => probeOpenSky('?lat=52.5200&lon=13.4050'));
  assert.equal(second.status, 200);
  assert.equal((await second.json()).states.length, 1);
  assert.equal(second.headers.get('x-opensky-auth-reason'), 'upstream_backoff');
  assert.equal(second.headers.get('x-opensky-auth-mode-used'), 'adsblol-regional');
  assert.equal(openSkyCalls.length, 1, 'primary must be skipped during the transport backoff');
  assert.equal(adsbCalls.length, 1, 'regional snapshot comes from its short-TTL cache');
});

test('OpenSky upstream 5xx becomes the labelled degraded 503 (never the old opaque 502 body)', async () => {
  _resetOpenSkyProxyStateForTest();
  const stub = async (url) => {
    if (String(url).startsWith('https://opensky-network.org/')) {
      return new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
    }
    if (String(url).startsWith('https://api.adsb.lol/')) {
      return new Response('<html>503 Service Unavailable</html>', { status: 503, headers: { 'content-type': 'text/html' } });
    }
    throw new Error(`unexpected upstream ${url}`);
  };
  const res = await withFetch(stub, () => probeOpenSky());
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.degraded, true);
  assert.equal(body.reason, 'opensky_http_502');
  assert.match(body.error, /OpenSky Network returned HTTP 502/);
  assert.notEqual(body.error, 'OpenSky proxy error');
  assert.equal(res.headers.get('x-opensky-auth-reason'), 'opensky_http_502');
  assert.equal(res.headers.get('retry-after'), '30');
});

test('no viewport params + stalled OpenSky serves the default home region instead of an anchorless 503', async () => {
  // Regression (card t_e2a2bddc): the bare /api/opensky probe has no lat/lon,
  // so the adsb.lol fallback used to be skipped entirely and every call on
  // Vercel ended in a labelled 503. The default region is the app's home view
  // (Austin, TX: 30.2672, -97.7431 → grid 30.25, -97.75).
  _resetOpenSkyProxyStateForTest();
  const adsbCalls = [];
  const stub = async (url, init = {}) => {
    const raw = String(url);
    if (raw.startsWith('https://opensky-network.org/')) return stallUntilAbort(raw, init);
    if (raw.startsWith('https://api.adsb.lol/')) {
      adsbCalls.push(raw);
      return jsonResponse(ADSB_LOL_REGIONAL);
    }
    throw new Error(`unexpected upstream ${raw}`);
  };
  const res = await withFetch(stub, () => probeOpenSky());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-flight-source'), 'adsb.lol');
  assert.equal(res.headers.get('x-opensky-auth-reason'), 'upstream_timeout');
  assert.match(res.headers.get('x-flight-coverage'), /250nm regional around 30\.25,-97\.75/);
  assert.equal(adsbCalls.length, 1);
  assert.equal(adsbCalls[0], 'https://api.adsb.lol/v2/lat/30.25/lon/-97.75/dist/250');
  assert.equal((await res.json()).states.length, 1);
});

test('bbox query forwards lamin/lomin/lamax/lomax to OpenSky and never reads or poisons the worldwide cache', async () => {
  _resetOpenSkyProxyStateForTest();
  const calls = [];
  const stub = async (url) => {
    calls.push(String(url));
    return jsonResponse(OPEN_SKY_OK);
  };
  const boxed = await withFetch(stub, () => probeOpenSky('?lamin=51&lomin=0&lamax=52&lomax=2'));
  assert.equal(boxed.status, 200);
  assert.equal(
    calls[0],
    'https://opensky-network.org/api/states/all?extended=1&lamin=51&lomin=0&lamax=52&lomax=2',
  );
  assert.equal(boxed.headers.get('x-flight-coverage'), 'requested bbox 51,0..52,2');
  assert.equal((await boxed.json()).states.length, 2);

  // A different box must not be answered from the shared snapshot cache…
  const otherBox = await withFetch(stub, () => probeOpenSky('?lamin=40&lomin=-75&lamax=41&lomax=-73'));
  assert.equal(otherBox.status, 200);
  assert.equal(calls.length, 2, 'a bbox answer must not be cached as the worldwide snapshot');
  assert.match(calls[1], /lamin=40&lomin=-75&lamax=41&lomax=-73$/);

  // …and a bbox answer must not displace the worldwide snapshot either.
  const worldwide = await withFetch(stub, () => probeOpenSky());
  assert.equal(worldwide.status, 200);
  assert.equal(calls.length, 3);
  assert.equal(calls[2], 'https://opensky-network.org/api/states/all?extended=1');
});

test('bbox query with stalled OpenSky serves adsb.lol around the box centre and filters states to the box', async () => {
  _resetOpenSkyProxyStateForTest();
  const adsbCalls = [];
  const adsbPayload = {
    now: Math.floor(Date.now() / 1000),
    ac: [
      { hex: '8a04a8', flight: 'CTV523', lat: 1.3571, lon: 103.9839, alt_baro: 0, gs: 4, track: 253, seen: 1, seen_pos: 1 },
      { hex: '761234', flight: 'OUTSIDE', lat: 4.5, lon: 106.5, alt_baro: 30000, gs: 420, track: 90, seen: 1, seen_pos: 1 },
    ],
  };
  const stub = async (url, init = {}) => {
    const raw = String(url);
    if (raw.startsWith('https://opensky-network.org/')) {
      assert.match(raw, /lamin=1&lomin=103&lamax=2&lomax=104$/, 'bbox must be forwarded even when OpenSky stalls');
      return stallUntilAbort(raw, init);
    }
    if (raw.startsWith('https://api.adsb.lol/')) {
      adsbCalls.push(raw);
      return jsonResponse(adsbPayload);
    }
    throw new Error(`unexpected upstream ${raw}`);
  };
  const res = await withFetch(stub, () => probeOpenSky('?lamin=1&lomin=103&lamax=2&lomax=104'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-flight-source'), 'adsb.lol');
  // Centre 1.5,103.5; half-diagonal ≈ 42.45 nm → radius 43 covers the box.
  assert.equal(adsbCalls.length, 1);
  assert.equal(adsbCalls[0], 'https://api.adsb.lol/v2/lat/1.5/lon/103.5/dist/43');
  assert.equal(res.headers.get('x-flight-count'), '1');
  assert.match(res.headers.get('x-flight-coverage'), /43nm regional around 1\.5,103\.5, filtered to requested bbox 1,103\.\.2,104/);
  const body = await res.json();
  assert.equal(body.states.length, 1);
  assert.equal(body.states[0][0], '8a04a8');
  assert.ok(body.states[0][5] >= 103 && body.states[0][5] <= 104, 'longitude inside the requested bbox');
  assert.ok(body.states[0][6] >= 1 && body.states[0][6] <= 2, 'latitude inside the requested bbox');
});

test('VERCEL=1: the regional adsb.lol source answers first and OpenSky is not attempted', async () => {
  // Vercel→OpenSky stalls on every cold function (measured >4.5 s); adsb.lol
  // answers from the same egress in ~0.4 s, so the regional source is primary
  // there. Regression for card t_e2a2bddc.
  _resetOpenSkyProxyStateForTest();
  process.env.VERCEL = '1';
  try {
    const openSkyCalls = [];
    const adsbCalls = [];
    const stub = async (url, init = {}) => {
      const raw = String(url);
      if (raw.startsWith('https://opensky-network.org/')) {
        openSkyCalls.push(raw);
        return stallUntilAbort(raw, init);
      }
      if (raw.startsWith('https://api.adsb.lol/')) {
        adsbCalls.push(raw);
        return jsonResponse(ADSB_LOL_REGIONAL);
      }
      throw new Error(`unexpected upstream ${raw}`);
    };
    const res = await withFetch(stub, () => probeOpenSky('?lat=52.5200&lon=13.4050'));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).states.length, 1);
    assert.equal(res.headers.get('x-flight-source'), 'adsb.lol');
    assert.equal(res.headers.get('x-opensky-auth-mode-used'), 'adsblol-regional');
    assert.equal(res.headers.get('x-opensky-auth-reason'), 'regional_primary_vercel');
    assert.equal(openSkyCalls.length, 0, 'OpenSky must not stall a Vercel request that adsb.lol can answer');
    assert.equal(adsbCalls.length, 1);

    // A bare probe is answered too, from the default home region.
    const bare = await withFetch(stub, () => probeOpenSky());
    assert.equal(bare.status, 200);
    assert.equal(adsbCalls.length, 2);
    assert.equal(adsbCalls[1], 'https://api.adsb.lol/v2/lat/30.25/lon/-97.75/dist/250');
  } finally {
    delete process.env.VERCEL;
  }
});

test('VERCEL=1: when adsb.lol fails the OpenSky primary is tried, with a single regional attempt', async () => {
  _resetOpenSkyProxyStateForTest();
  process.env.VERCEL = '1';
  try {
    const calls = [];
    const stub = async (url, init = {}) => {
      const raw = String(url);
      if (raw.startsWith('https://opensky-network.org/')) {
        calls.push(raw);
        return jsonResponse(OPEN_SKY_OK);
      }
      if (raw.startsWith('https://api.adsb.lol/')) {
        calls.push(raw);
        return new Response('<html>503 Service Unavailable</html>', { status: 503, headers: { 'content-type': 'text/html' } });
      }
      throw new Error(`unexpected upstream ${raw}`);
    };
    const res = await withFetch(stub, () => probeOpenSky('?lat=52.5200&lon=13.4050'));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).states.length, 2);
    assert.equal(res.headers.get('x-opensky-auth-mode-used'), 'anon');
    assert.equal(calls.filter((c) => c.startsWith('https://api.adsb.lol/')).length, 1);
    assert.equal(calls.filter((c) => c.startsWith('https://opensky-network.org/')).length, 1);
    assert.equal(calls[calls.length - 1], 'https://opensky-network.org/api/states/all?extended=1');
  } finally {
    delete process.env.VERCEL;
  }
});

test('VERCEL=1: when both sources fail the labelled 503 is returned without a second regional attempt', async () => {
  _resetOpenSkyProxyStateForTest();
  process.env.VERCEL = '1';
  try {
    const adsbCalls = [];
    const openSkyCalls = [];
    const stub = async (url, init = {}) => {
      const raw = String(url);
      if (raw.startsWith('https://opensky-network.org/')) {
        openSkyCalls.push(raw);
        return stallUntilAbort(raw, init);
      }
      if (raw.startsWith('https://api.adsb.lol/')) {
        adsbCalls.push(raw);
        return new Response('<html>503 Service Unavailable</html>', { status: 503, headers: { 'content-type': 'text/html' } });
      }
      throw new Error(`unexpected upstream ${raw}`);
    };
    const res = await withFetch(stub, () => probeOpenSky('?lat=52.5200&lon=13.4050'));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.degraded, true);
    assert.equal(body.reason, 'upstream_timeout');
    assert.equal(res.headers.get('x-flight-degraded'), 'upstream-unavailable');
    assert.equal(adsbCalls.length, 1, 'the regional source was already tried first — do not retry it');
    assert.equal(openSkyCalls.length, 1);
  } finally {
    delete process.env.VERCEL;
  }
});

test('Overpass fan-out sends Accept + User-Agent and rotates past a 406 refusal', async () => {
  const seen = [];
  const payload = await fetchOverpassPayload('data=[out:json];node(1);out;', 4096, {
    endpoints: [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
    ],
    fetchImpl: async (endpoint, init = {}) => {
      seen.push({ endpoint, headers: init.headers || {}, method: init.method });
      if (endpoint.includes('overpass-api.de')) {
        return new Response('<html>406 Not Acceptable</html>', { status: 406, headers: { 'content-type': 'text/html' } });
      }
      return jsonResponse({ elements: [{ type: 'node', id: 1 }] });
    },
    readBody: async (response) => response.text(),
    simplify: (text) => text,
  });
  assert.equal(seen.length, 2, 'the 406 mirror must rotate to the next mirror');
  assert.equal(payload.status, 200);
  assert.equal(payload.endpoint, 'https://overpass.kumi.systems/api/interpreter');
  assert.equal(payload.rateLimited, false);
  assert.equal(payload.runtimeError, false);
  assert.deepEqual(JSON.parse(payload.body).elements, [{ type: 'node', id: 1 }]);
  for (const call of seen) {
    assert.equal(call.method, 'POST');
    assert.equal(call.headers.Accept, 'application/json');
    assert.equal(call.headers['User-Agent'], userAgent('overpass-proxy'));
    assert.equal(call.headers['Content-Type'], 'application/x-www-form-urlencoded');
  }
});
