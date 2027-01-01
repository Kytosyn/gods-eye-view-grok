// HTTP-level contract tests for the keyless encyclopedic-search proxy
// (gev/src/data/wikiProxy.js — GET /api/wiki, served by Vite dev/preview and
// the production Nitro /api bridge). Deterministic: the real handler runs
// behind a node:http server, the upstream fetch is stubbed and counted, and the
// clock is injectable. No live network.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createWikiProxy } from './wikiProxy.js';
import { GEOCODE_USER_AGENT } from './keylessGeocode.js';

const WIKI_CACHE_MS = 10 * 60_000;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const WD_SEARCH = {
  searchinfo: { search: 'Rotterdam' },
  search: [
    {
      id: 'Q34370',
      title: 'Q34370',
      label: 'Rotterdam',
      description: 'city in South Holland, the Netherlands',
    },
    {
      id: 'Q105619817',
      title: 'Q105619817',
      label: 'RotterdaM',
      description: 'Dutch StarCraft II player and caster',
    },
  ],
  success: 1,
};

const WP_OPENSEARCH = [
  'Rotterdam',
  ['Rotterdam', 'Rotterdam Centraal station'],
  ['', ''],
  ['https://en.wikipedia.org/wiki/Rotterdam', 'https://en.wikipedia.org/wiki/Rotterdam_Centraal_station'],
];

const WP_SUMMARIES = {
  Rotterdam: {
    title: 'Rotterdam',
    description: 'City in South Holland, Netherlands',
    coordinates: { lat: 51.92, lon: 4.48 },
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Rotterdam' } },
  },
  'Rotterdam Centraal station': {
    title: 'Rotterdam Centraal station',
    description: 'Main railway station in Rotterdam',
    coordinates: { lat: 51.9225, lon: 4.4689 },
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Rotterdam_Centraal_station' } },
  },
};

/** wbgetentities stub: P625 for Q34370, claims without P625 for Q105619817. */
function entitiesFor(ids) {
  const entities = {};
  for (const id of ids) {
    if (id === 'Q34370') {
      entities[id] = {
        claims: { P625: [{ rank: 'normal', mainsnak: { datavalue: { value: { latitude: 51.92, longitude: 4.48 } } } }] },
      };
    } else {
      entities[id] = { claims: { P31: [] } };
    }
  }
  return { entities };
}

/** Fetch stub routing by upstream host + action; records every upstream call. */
function stubUpstream({
  wdSearch = () => jsonResponse(WD_SEARCH),
  wdEntities = (url) => {
    const ids = new URL(url).searchParams.get('ids')?.split('|').filter(Boolean) || [];
    return jsonResponse(entitiesFor(ids));
  },
  wpOpensearch = () => jsonResponse(WP_OPENSEARCH),
  wpSummary = (url) => {
    const title = decodeURIComponent(url.split('/page/summary/')[1] || '').replace(/_/g, ' ');
    return WP_SUMMARIES[title] ? jsonResponse(WP_SUMMARIES[title]) : jsonResponse({}, 404);
  },
} = {}) {
  const calls = [];
  const headersSeen = [];
  const impl = async (url, init = {}) => {
    const raw = String(url);
    calls.push(raw);
    if (init.headers) headersSeen.push(init.headers);
    const parsed = new URL(raw);
    if (parsed.hostname === 'www.wikidata.org' && parsed.pathname === '/w/api.php') {
      const action = parsed.searchParams.get('action');
      if (action === 'wbsearchentities') return wdSearch(raw, calls);
      if (action === 'wbgetentities') return wdEntities(raw, calls);
      throw new Error(`unexpected wikidata action: ${action}`);
    }
    if (parsed.hostname === 'en.wikipedia.org' && parsed.pathname === '/w/api.php') {
      if (parsed.searchParams.get('action') === 'opensearch') return wpOpensearch(raw, calls);
      throw new Error(`unexpected wikipedia action: ${parsed.searchParams.get('action')}`);
    }
    if (parsed.hostname === 'en.wikipedia.org' && parsed.pathname.startsWith('/api/rest_v1/page/summary/')) {
      return wpSummary(raw, calls);
    }
    throw new Error(`unexpected upstream: ${raw}`);
  };
  return { impl, calls, headersSeen };
}

/**
 * Mount the plugin's connect handler at /api/wiki behind a real HTTP server.
 * The mount strips the /api/wiki prefix the same way connect does.
 */
async function startProxy(options = {}) {
  const proxy = createWikiProxy(options);
  let handler = null;
  proxy.configureServer({
    middlewares: {
      use(path, fn) {
        assert.equal(path, '/api/wiki');
        handler = fn;
      },
    },
  });
  assert.ok(handler, 'wiki handler was not registered');

  let received = 0;
  const server = http.createServer((req, res) => {
    received += 1;
    const prefix = '/api/wiki';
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

async function withQuietWarn(fn) {
  const original = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = original;
  }
}

const down = async () => { throw new Error('upstream down'); };

// --- 1. Input validation ---

test('GET /api/wiki without q, or with blank/whitespace/control-char q, returns 400 JSON and never fetches upstream', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    for (const qs of ['', '?q=', '?q=%20%20%09', '?q=%00%01%7f', '?q=%0a%0d%20', '?limit=5', '?query=%20']) {
      const r = await h.request(`/api/wiki${qs}`);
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

test('POST and PUT /api/wiki return 405 JSON', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    for (const method of ['POST', 'PUT']) {
      const r = await h.request('/api/wiki?q=Rotterdam', { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(r.body.error, 'Method Not Allowed');
    }
    assert.equal(calls.length, 0);
  } finally {
    await h.close();
  }
});

// --- 3. Wikidata path: search → claims → coordinate ---

test('GET /api/wiki?q=Rotterdam returns Wikidata rows with the P625 coordinate, attribution and a public item url', async () => {
  const { impl, calls, headersSeen } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/wiki?q=Rotterdam&limit=3');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(r.headers.get('x-wiki-cache'), 'MISS');
    assert.equal(r.body.query, 'Rotterdam');
    assert.equal(r.body.provider, 'wikidata');
    assert.equal(typeof r.body.attribution, 'string');
    assert.match(r.body.attribution, /Wikidata.*CC0/);
    assert.match(r.body.attribution, /Wikipedia.*CC BY-SA 4\.0/);
    assert.equal(typeof r.body.fetchedAt, 'number');
    assert.equal(r.body.results.length, 2);

    const [rotterdam, player] = r.body.results;
    assert.equal(rotterdam.id, 'Q34370');
    assert.equal(rotterdam.title, 'Rotterdam');
    assert.equal(rotterdam.description, 'city in South Holland, the Netherlands');
    assert.equal(rotterdam.url, 'https://www.wikidata.org/wiki/Q34370');
    assert.equal(rotterdam.lat, 51.92);
    assert.equal(rotterdam.lon, 4.48);
    assert.equal(rotterdam.source, 'wikidata');
    // a claim-less item is still returned as an info hit
    assert.equal(player.id, 'Q105619817');
    assert.equal(player.lat, null);
    assert.equal(player.lon, null);

    // wbsearchentities then one batched wbgetentities call
    assert.equal(calls.length, 2);
    assert.match(calls[0], /action=wbsearchentities/);
    assert.match(calls[0], /language=en/);
    assert.match(calls[0], /limit=3/);
    assert.match(calls[1], /action=wbgetentities/);
    assert.match(calls[1], /props=claims/);
    assert.match(calls[1], /ids=Q34370%7CQ105619817/);

    // Outbound identity is the Kytosyn repo User-Agent, not the upstream project URL.
    for (const headers of headersSeen) {
      assert.equal(headers['User-Agent'], GEOCODE_USER_AGENT);
      assert.match(headers['User-Agent'], /Kytosyn\/gods-eye-view-grok/);
      assert.equal(headers['Accept-Language'], 'en');
    }
  } finally {
    await h.close();
  }
});

test('info hits with no coordinate are still 200 rows (lat/lon null) and do not trigger the Wikipedia source', async () => {
  const { impl, calls } = stubUpstream({
    wdSearch: () => jsonResponse({
      search: [{ id: 'Q105619817', label: 'RotterdaM', description: 'Dutch StarCraft II player and caster' }],
    }),
    wdEntities: () => jsonResponse({ entities: { Q105619817: { claims: {} } } }),
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/wiki?q=RotterdaM');
    assert.equal(r.status, 200);
    assert.equal(r.body.provider, 'wikidata');
    assert.equal(r.body.results.length, 1);
    assert.equal(r.body.results[0].lat, null);
    assert.equal(r.body.results[0].lon, null);
    assert.equal(calls.length, 2, 'no Wikipedia fallback when Wikidata returned rows');
  } finally {
    await h.close();
  }
});

test('a failed wbgetentities claims call degrades to coord-less rows rather than failing the request', async () => {
  const { impl, calls } = stubUpstream({ wdEntities: down });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/wiki?q=Rotterdam');
    assert.equal(r.status, 200);
    assert.equal(r.body.provider, 'wikidata');
    assert.equal(r.body.results.length, 2);
    assert.equal(r.body.results[0].title, 'Rotterdam');
    assert.equal(r.body.results[0].lat, null);
    assert.equal(calls.length, 2);
  } finally {
    await h.close();
  }
});

// --- 4. Wikipedia secondary source ---

test('Wikipedia opensearch + REST summary answers when Wikidata yields nothing, with a coordinate', async () => {
  const { impl, calls } = stubUpstream({
    wdSearch: () => jsonResponse({ searchinfo: { search: 'Rotterdam' }, search: [], success: 1 }),
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/wiki?q=Rotterdam&limit=2');
    assert.equal(r.status, 200);
    assert.equal(r.body.provider, 'wikipedia');
    assert.equal(r.body.results.length, 2);
    const first = r.body.results[0];
    assert.equal(first.id, 'enwiki:Rotterdam');
    assert.equal(first.title, 'Rotterdam');
    assert.equal(first.url, 'https://en.wikipedia.org/wiki/Rotterdam');
    assert.equal(first.source, 'wikipedia');
    assert.equal(first.lat, 51.92);
    assert.equal(first.lon, 4.48);
    assert.equal(first.description, 'City in South Holland, Netherlands');
    assert.equal(r.body.results[1].lat, 51.9225);
    // 1 wbsearchentities + 2 summary calls (one per opensearch row); opensearch itself is one of them
    assert.ok(calls.some((u) => /en\.wikipedia\.org\/w\/api\.php\?action=opensearch/.test(u)));
    assert.equal(calls.filter((u) => u.includes('/api/rest_v1/page/summary/')).length, 2);
  } finally {
    await h.close();
  }
});

test('Wikipedia rows survive a failing summary call (coord-less info hits)', async () => {
  const { impl } = stubUpstream({
    wdSearch: () => jsonResponse({ search: [] }),
    wpSummary: down,
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await withQuietWarn(() => h.request('/api/wiki?q=Rotterdam'));
    assert.equal(r.status, 200);
    assert.equal(r.body.provider, 'wikipedia');
    assert.equal(r.body.results.length, 2);
    assert.equal(r.body.results[0].lat, null);
    assert.equal(r.body.results[0].lon, null);
  } finally {
    await h.close();
  }
});

test('a failing Wikidata source falls through to Wikipedia', async () => {
  const { impl, calls } = stubUpstream({ wdSearch: down });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await h.request('/api/wiki?q=Rotterdam');
    assert.equal(r.status, 200);
    assert.equal(r.body.provider, 'wikipedia');
    assert.equal(r.body.results.length, 2);
    assert.match(calls[0], /wikidata\.org/);
    assert.ok(calls.some((u) => /en\.wikipedia\.org/.test(u)));
  } finally {
    await h.close();
  }
});

// --- 5. Failure and empty semantics ---

test('every upstream failing returns 503 JSON with results: []', async () => {
  const { impl, calls } = stubUpstream({ wdSearch: down, wpOpensearch: down });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const r = await withQuietWarn(() => h.request('/api/wiki?q=Nowhere'));
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.deepEqual(r.body.results, []);
    assert.equal(typeof r.body.error, 'string');
    assert.equal(calls.length, 2, 'wikidata then wikipedia were both attempted');
  } finally {
    await h.close();
  }
});

test('a reachable zero-match query returns 200 results: [] (not 503) and is not cached', async () => {
  const { impl, calls } = stubUpstream({
    wdSearch: () => jsonResponse({ search: [] }),
    wpOpensearch: () => jsonResponse(['xqzvbnmplk', [], [], []]),
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const first = await h.request('/api/wiki?q=xqzvbnmplk');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-wiki-cache'), 'MISS');
    assert.deepEqual(first.body.results, []);
    assert.equal(first.body.provider, null);
    assert.equal(calls.length, 2);

    const second = await h.request('/api/wiki?q=xqzvbnmplk');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-wiki-cache'), 'MISS');
    assert.equal(calls.length, 4, 'empty results are not cached');
  } finally {
    await h.close();
  }
});

// --- 6. Cache: TTL, lowercased query + limit, whitespace ---

test('MISS then HIT inside the 10-minute TTL, and expiry refetches', async () => {
  let clock = 1_700_000_000_000;
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl, now: () => clock });
  try {
    const first = await h.request('/api/wiki?q=Rotterdam');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-wiki-cache'), 'MISS');
    assert.equal(calls.length, 2);

    const second = await h.request('/api/wiki?q=Rotterdam');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-wiki-cache'), 'HIT');
    assert.deepEqual(second.body.results, first.body.results);
    assert.equal(calls.length, 2, 'HIT must not call upstream again');

    clock += WIKI_CACHE_MS + 1;
    const expired = await h.request('/api/wiki?q=Rotterdam');
    assert.equal(expired.headers.get('x-wiki-cache'), 'MISS');
    assert.equal(calls.length, 4, 'expired entry refetches');
  } finally {
    await h.close();
  }
});

test('the cache key is the lowercased query plus the limit: case/whitespace variants HIT, a different limit is a MISS', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl });
  try {
    assert.equal((await h.request('/api/wiki?q=Rotterdam')).headers.get('x-wiki-cache'), 'MISS');
    assert.equal((await h.request('/api/wiki?q=ROTTERDAM')).headers.get('x-wiki-cache'), 'HIT');
    assert.equal((await h.request('/api/wiki?q=%20%20rotterdam%20%20')).headers.get('x-wiki-cache'), 'HIT');
    assert.equal(calls.length, 2, 'case/whitespace variants share one cache entry');

    const differentLimit = await h.request('/api/wiki?q=Rotterdam&limit=2');
    assert.equal(differentLimit.headers.get('x-wiki-cache'), 'MISS', 'limit is part of the cache key');
    assert.equal(differentLimit.body.results.length, 2);
    assert.ok(calls.length > 2);
  } finally {
    await h.close();
  }
});

// --- 7. Limit clamping and q length ---

test('invalid limit is clamped: limit=0 returns 1 result, limit=500 caps at 10, garbage falls back to 5', async () => {
  const { impl, calls } = stubUpstream({
    wdSearch: (url) => {
      const limit = Number(new URL(url).searchParams.get('limit'));
      return jsonResponse({
        search: Array.from({ length: Math.max(limit, 1) }, (_, i) => ({
          id: `Q${100 + i}`,
          label: `Entity ${i + 1}`,
          description: 'test entity',
        })),
      });
    },
    wdEntities: (url) => {
      const ids = new URL(url).searchParams.get('ids')?.split('|').filter(Boolean) || [];
      return jsonResponse(entitiesFor(ids));
    },
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const zero = await h.request('/api/wiki?q=ClampTown&limit=0');
    assert.equal(zero.status, 200);
    assert.equal(zero.body.results.length, 1);

    const huge = await h.request('/api/wiki?q=ClampTown&limit=500');
    assert.equal(huge.status, 200);
    assert.equal(huge.body.results.length, 10, 'limit caps at 10');

    const garbage = await h.request('/api/wiki?q=ClampTown&limit=abc');
    assert.equal(garbage.status, 200);
    assert.equal(garbage.body.results.length, 5, 'non-numeric limit falls back to 5');
    assert.ok(calls.some((u) => /limit=10/.test(u)));
  } finally {
    await h.close();
  }
});

test('q over 160 characters is truncated, and a sentence or emoji query does not crash', async () => {
  const { impl, calls } = stubUpstream({
    wdSearch: () => jsonResponse({ search: [] }),
    wpOpensearch: () => jsonResponse(['q', [], [], []]),
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const long = await h.request(`/api/wiki?q=${'a'.repeat(500)}`);
    assert.equal(long.status, 200);
    assert.equal(long.body.query.length, 160, 'q is truncated to 160 characters');
    assert.ok(calls.some((u) => /search=a{160}(&|$)/.test(decodeURIComponent(u).replace(/\+/g, ' '))));

    const sentence = await h.request(`/api/wiki?q=${encodeURIComponent('the quick brown fox jumps over the lazy dog near the river')}`);
    assert.equal(sentence.status, 200);
    assert.deepEqual(sentence.body.results, []);

    const emoji = await h.request(`/api/wiki?q=${encodeURIComponent('🚀🔥')}`);
    assert.equal(emoji.status, 200);
    assert.equal(emoji.body.query, '🚀🔥');
    assert.deepEqual(emoji.body.results, []);
  } finally {
    await h.close();
  }
});

// --- 8. Rate limit + coalescing ---

test('exceeding the per-client rate limit returns 429 JSON with Retry-After: 10 and no upstream fetch', async () => {
  const { impl, calls } = stubUpstream();
  const h = await startProxy({ fetchImpl: impl, rateLimit: { windowMs: 60_000, max: 2, globalMax: 100 } });
  try {
    assert.equal((await h.request('/api/wiki?q=One')).status, 200);
    assert.equal((await h.request('/api/wiki?q=Two')).status, 200);
    const limited = await h.request('/api/wiki?q=Three');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '10');
    assert.equal(limited.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(typeof limited.body.error, 'string');
    assert.deepEqual(limited.body.results, []);
    assert.equal(calls.length, 4, 'the rate-limited request never reached upstream');

    // Method check runs before the limiter: a non-GET is still 405, not 429.
    const post = await h.request('/api/wiki?q=Four', { method: 'POST' });
    assert.equal(post.status, 405);
  } finally {
    await h.close();
  }
});

test('concurrent identical queries coalesce into one upstream lookup; the later response is INFLIGHT', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { impl, calls } = stubUpstream({
    wdSearch: async () => {
      await gate;
      return jsonResponse(WD_SEARCH);
    },
  });
  const h = await startProxy({ fetchImpl: impl });
  try {
    const pending = [
      h.request('/api/wiki?q=Rotterdam'),
      h.request('/api/wiki?q=Rotterdam'),
    ];
    while (h.received < 2) await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(calls.length, 1, 'only one upstream fetch should be in flight');
    release();
    const responses = await Promise.all(pending);
    for (const r of responses) {
      assert.equal(r.status, 200);
      assert.equal(r.body.query, 'Rotterdam');
      assert.equal(r.body.results.length, 2);
    }
    assert.deepEqual(
      responses.map((r) => r.headers.get('x-wiki-cache')).sort(),
      ['INFLIGHT', 'MISS'],
    );
    assert.equal(calls.length, 2, 'the coalesced pair shares one wbsearchentities + one wbgetentities call');
  } finally {
    release();
    await h.close();
  }
});
