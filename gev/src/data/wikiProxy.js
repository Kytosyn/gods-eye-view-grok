// @ts-nocheck
/**
 * Keyless public encyclopedic search proxy: GET /api/wiki.
 *
 *   GET /api/wiki?q=<text>[&limit=1..10]
 *     → { query, provider, attribution, fetchedAt, results: [{ id, title,
 *         description, url, lat, lon, source }] }
 *
 * Wikidata `wbsearchentities` (language en) → `wbgetentities` (props=claims)
 * → P625 coordinate; Wikipedia `action=opensearch` + REST summary is the
 * secondary source when Wikidata yields nothing. Both are public, keyless and
 * need no sign-up (Wikidata CC0 1.0, Wikipedia CC BY-SA 4.0).
 *
 * Lives in its own module (like geocodeProxy.js) so the HTTP contract — 400 on
 * missing/blank q, 405 on non-GET, limit clamping, the 10-minute cache keyed on
 * lowercased query+limit, per-client rate limit (429 + Retry-After) and 503
 * when every upstream fails — is testable over HTTP with a stub upstream
 * (wikiProxy.test.mjs). gev/vite.config.js registers it for dev + preview and
 * gev/connect-adapter.mjs reuses it for the production Nitro /api bridge.
 *
 * @module wikiProxy
 */
import { GEOCODE_USER_AGENT } from './keylessGeocode.js';
import {
  clampInt,
  clientKey,
  coalesceProxyRequest,
  fetchRegionalJson,
  makeRateLimiter,
} from './proxyHttp.js';
import {
  WIKI_ATTRIBUTION,
  WIKI_MAX_QUERY_LENGTH,
  WIKI_MAX_RESULTS,
  attachWikidataCoordinates,
  attachWikipediaSummaries,
  buildWikidataEntitiesUrl,
  buildWikidataSearchUrl,
  buildWikipediaOpensearchUrl,
  buildWikipediaSummaryUrl,
  normalizeWikidataSearch,
  normalizeWikipediaOpensearch,
  normalizeWikipediaSummary,
} from './wikiSearch.js';

const WIKI_CACHE_MS = 10 * 60_000;
const WIKI_MAX_CACHE = 500;
const WIKI_UPSTREAM_TIMEOUT_MS = 8000;
const WIKI_SEARCH_MAX_BYTES = 512 * 1024;
const WIKI_ENTITIES_MAX_BYTES = 2 * 1024 * 1024;
const WIKI_SUMMARY_MAX_BYTES = 256 * 1024;
const WIKIPEDIA_SUMMARY_MAX_ROWS = 3;

/**
 * Build the Vite plugin (also consumed by gev/connect-adapter.mjs) around one
 * wiki-search cache + rate limiter.
 *
 * @param {object} [options]
 * @param {Function} [options.fetchImpl] Upstream fetch (default: global fetch).
 * @param {() => number} [options.now] Clock for TTL checks.
 * @param {{windowMs:number,max:number,globalMax:number}} [options.rateLimit]
 */
export function createWikiProxy({
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  rateLimit = { windowMs: 60_000, max: 60, globalMax: 240 },
} = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const allowRequest = makeRateLimiter(rateLimit);

  function trimWikiCache() {
    while (cache.size > WIKI_MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  // Kytosyn repo identity (GEOCODE_USER_AGENT), not the upstream project URL:
  // Wikimedia asks for a descriptive UA with contact info.
  function wikiHeaders() {
    return {
      'User-Agent': GEOCODE_USER_AGENT,
      'Accept-Language': 'en',
      Accept: 'application/json',
    };
  }

  async function fetchWikidata(query, limit) {
    const searchPayload = await fetchRegionalJson(buildWikidataSearchUrl(query, limit), {
      headers: wikiHeaders(),
      timeoutMs: WIKI_UPSTREAM_TIMEOUT_MS,
      maxBytes: WIKI_SEARCH_MAX_BYTES,
      fetchImpl,
    });
    const rows = normalizeWikidataSearch(searchPayload, { limit });
    if (!rows.length) return rows;
    // Coordinates live in the claims, not in wbsearchentities: one batched
    // wbgetentities call. If that claims call fails the search rows still
    // stand as info hits (lat/lon null) rather than sinking the whole source.
    try {
      const entitiesPayload = await fetchRegionalJson(buildWikidataEntitiesUrl(rows.map((row) => row.id)), {
        headers: wikiHeaders(),
        timeoutMs: WIKI_UPSTREAM_TIMEOUT_MS,
        maxBytes: WIKI_ENTITIES_MAX_BYTES,
        fetchImpl,
      });
      return attachWikidataCoordinates(rows, entitiesPayload);
    } catch {
      return rows;
    }
  }

  async function fetchWikipedia(query, limit) {
    const payload = await fetchRegionalJson(buildWikipediaOpensearchUrl(query, limit), {
      headers: wikiHeaders(),
      timeoutMs: WIKI_UPSTREAM_TIMEOUT_MS,
      maxBytes: WIKI_SEARCH_MAX_BYTES,
      fetchImpl,
    });
    let rows = normalizeWikipediaOpensearch(payload, { limit });
    if (!rows.length) return rows;
    // opensearch carries no coordinates; the REST summary adds them for the
    // top rows only (best effort — a failed summary leaves the row coord-less).
    const summaries = new Map();
    await Promise.all(rows.slice(0, WIKIPEDIA_SUMMARY_MAX_ROWS).map(async (row) => {
      try {
        const summaryPayload = await fetchRegionalJson(buildWikipediaSummaryUrl(row.title), {
          headers: wikiHeaders(),
          timeoutMs: WIKI_UPSTREAM_TIMEOUT_MS,
          maxBytes: WIKI_SUMMARY_MAX_BYTES,
          fetchImpl,
        });
        const summary = normalizeWikipediaSummary(summaryPayload);
        if (summary) summaries.set(row.title, summary);
      } catch {
        /* summary is best-effort */
      }
    }));
    rows = attachWikipediaSummaries(rows, summaries);
    return rows;
  }

  async function fetchWikiLookup(query, limit) {
    const failures = [];
    let answered = false;
    try {
      const results = await fetchWikidata(query, limit);
      answered = true;
      if (results.length) return { provider: 'wikidata', results, detail: null };
      failures.push('wikidata: no results');
    } catch (error) {
      failures.push(`wikidata: ${error?.message || 'failed'}`);
    }
    try {
      const results = await fetchWikipedia(query, limit);
      answered = true;
      if (results.length) return { provider: 'wikipedia', results, detail: null };
      failures.push('wikipedia: no results');
    } catch (error) {
      failures.push(`wikipedia: ${error?.message || 'failed'}`);
    }
    // Every upstream errored (not merely "no match"): surface it so the handler
    // answers 503 — never a 200 empty payload that looks like "nothing known".
    if (!answered) throw new Error(`All wiki sources failed: ${failures.join('; ') || 'no upstream'}`);
    return { provider: null, results: [], detail: failures.join('; ') || null };
  }

  function sendJson(res, statusCode, body, extraHeaders = {}) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(JSON.stringify(body));
  }

  async function handleWiki(url, res) {
    const rawQuery = url.searchParams.get('q') ?? url.searchParams.get('query') ?? '';
    const query = rawQuery
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, WIKI_MAX_QUERY_LENGTH);
    if (!query) {
      sendJson(res, 400, { error: 'q query param required', results: [] });
      return;
    }
    const limit = clampInt(url.searchParams.get('limit'), 1, WIKI_MAX_RESULTS, 5);
    const key = `${query.toLowerCase()}|${limit}`;
    const nowMs = now();
    const cached = cache.get(key);
    if (cached && nowMs - cached.cachedAt <= WIKI_CACHE_MS) {
      sendJson(res, 200, cached.payload, {
        'Cache-Control': 'public, max-age=300',
        'X-Wiki-Cache': 'HIT',
      });
      return;
    }
    const request = coalesceProxyRequest(inFlight, key, async () => {
      const outcome = await fetchWikiLookup(query, limit);
      const payload = {
        query,
        provider: outcome.provider,
        attribution: WIKI_ATTRIBUTION,
        fetchedAt: now(),
        results: outcome.results,
        ...(outcome.results.length ? {} : { detail: outcome.detail }),
      };
      if (outcome.results.length) {
        cache.set(key, { payload, cachedAt: now() });
        trimWikiCache();
      }
      return payload;
    });
    try {
      const payload = await request.promise;
      sendJson(res, 200, payload, {
        'Cache-Control': 'public, max-age=300',
        'X-Wiki-Cache': request.shared ? 'INFLIGHT' : 'MISS',
      });
    } catch (error) {
      console.warn('[wiki] lookup failed:', error?.message || error);
      sendJson(res, 503, { error: 'Wiki search temporarily unavailable', results: [] });
    }
  }

  function install(middlewares) {
    middlewares.use('/api/wiki', async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }
      if (!allowRequest(clientKey(req))) {
        sendJson(res, 429, { error: 'Rate limit exceeded', results: [] }, { 'Retry-After': '10' });
        return;
      }
      const incoming = new URL(req.url || '', 'http://localhost');
      await handleWiki(incoming, res);
    });
  }

  return {
    name: 'wiki-proxy',
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}
