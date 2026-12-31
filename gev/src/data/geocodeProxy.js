// @ts-nocheck
/**
 * Keyless public geocoder proxy: GET /api/geocode and GET /api/geocode/reverse.
 *
 * Extracted from gev/vite.config.js so the HTTP contract — the 400/405/429
 * status codes, Cache-Control and X-Geocode-Cache (MISS/HIT/INFLIGHT/STALE),
 * the stale-on-failure fallback, limit clamping and cache-key normalisation —
 * can be tested deterministically over HTTP without a Vite server or a network
 * (see geocodeProxy.test.mjs). Vite registers the same handler for dev and
 * preview, and gev/connect-adapter.mjs reuses it for the production Nitro
 * middleware.
 *
 *   GET /api/geocode?q=<place>[&lat=&lon=&limit=]
 *     → { query, provider, attribution, fetchedAt, results: [{ lat, lon, label,
 *         primaryName, types, viewport, ... }] }
 *   GET /api/geocode/reverse?lat=&lon=
 *     → { lat, lon, label, name, address, provider, attribution, fetchedAt }
 *
 * Nominatim (1 req/s shared slot, in-memory cache) → Photon → Overpass (only
 * for a view-biased search). No key, no sign-up, no filesystem writes.
 *
 * @module geocodeProxy
 */
import {
  GEOCODE_ATTRIBUTION,
  GEOCODE_USER_AGENT,
  NOMINATIM_SEARCH_URL,
  NOMINATIM_REVERSE_URL,
  PHOTON_SEARCH_URL,
  PHOTON_REVERSE_URL,
  normalizeNominatimSearch,
  normalizePhotonSearch,
  normalizeOverpassSearch,
  normalizeNominatimReverse,
  normalizePhotonReverse,
} from './keylessGeocode.js';
import {
  OVERPASS_UPSTREAMS,
  clampInt,
  clientKey,
  coalesceProxyRequest,
  fetchRegionalJson,
  makeRateLimiter,
  readResponseJsonCapped,
  requiredFiniteQueryNumber,
} from './proxyHttp.js';

const GEOCODE_CACHE_MS = 10 * 60_000;
const GEOCODE_REVERSE_CACHE_MS = 24 * 60 * 60_000;
const GEOCODE_STALE_MS = 6 * 60 * 60_000;
const GEOCODE_MAX_CACHE = 800;
const GEOCODE_MAX_RESULTS = 10;
const GEOCODE_MAX_QUERY_LENGTH = 160;
const GEOCODE_MAX_BYTES = 512 * 1024;

/**
 * Build the Vite plugin (also consumed by gev/connect-adapter.mjs) around one
 * geocode cache + rate limiter.
 *
 * @param {object} [options]
 * @param {Function} [options.fetchImpl] Upstream fetch (default: global fetch).
 * @param {(task: Function) => Promise<any>} [options.withNominatimSlot] Shared
 *   1 req/s Nominatim queue (default: run immediately — tests).
 * @param {() => number} [options.now] Clock for TTL/staleness checks.
 * @param {{windowMs:number,max:number,globalMax:number}} [options.rateLimit]
 */
export function createGeocodeProxy({
  fetchImpl = (...args) => fetch(...args),
  withNominatimSlot = (task) => task(),
  now = () => Date.now(),
  rateLimit = { windowMs: 60_000, max: 60, globalMax: 240 },
} = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const allowRequest = makeRateLimiter(rateLimit);

  function trimGeocodeCache() {
    while (cache.size > GEOCODE_MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  function geocodeHeaders() {
    return {
      'User-Agent': GEOCODE_USER_AGENT,
      'Accept-Language': 'en',
      Accept: 'application/json',
    };
  }

  function geocodeBiasFromParams(params) {
    let lat = requiredFiniteQueryNumber(params, 'lat');
    if (lat === null) lat = requiredFiniteQueryNumber(params, 'latitude');
    let lon = requiredFiniteQueryNumber(params, 'lon');
    if (lon === null) lon = requiredFiniteQueryNumber(params, 'lng');
    if (lon === null) lon = requiredFiniteQueryNumber(params, 'longitude');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat, lon };
  }

  async function nominatimSearch(query, bias, limit) {
    const params = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      addressdetails: '1',
      limit: String(limit),
      'accept-language': 'en',
    });
    if (bias) {
      // A ±0.6° viewbox (≈65 km) nudges same-named places toward what the user
      // is looking at without excluding the rest of the world (bounded=0).
      const dLat = 0.6;
      const dLon = Math.min(2, Math.max(0.6, 0.6 / Math.max(0.2, Math.cos((bias.lat * Math.PI) / 180))));
      const west = (bias.lon - dLon).toFixed(4);
      const east = (bias.lon + dLon).toFixed(4);
      const north = Math.min(89.9, bias.lat + dLat).toFixed(4);
      const south = Math.max(-89.9, bias.lat - dLat).toFixed(4);
      params.set('viewbox', `${west},${north},${east},${south}`);
      params.set('bounded', '0');
    }
    const payload = await withNominatimSlot(() => fetchRegionalJson(`${NOMINATIM_SEARCH_URL}?${params}`, {
      headers: geocodeHeaders(),
      timeoutMs: 8000,
      maxBytes: GEOCODE_MAX_BYTES,
      fetchImpl,
    }));
    return normalizeNominatimSearch(payload, { limit });
  }

  async function photonSearch(query, bias, limit) {
    const params = new URLSearchParams({ q: query, limit: String(limit), lang: 'en' });
    if (bias) {
      params.set('lat', bias.lat.toFixed(4));
      params.set('lon', bias.lon.toFixed(4));
    }
    const payload = await fetchRegionalJson(`${PHOTON_SEARCH_URL}?${params}`, {
      headers: geocodeHeaders(),
      timeoutMs: 8000,
      maxBytes: GEOCODE_MAX_BYTES,
      fetchImpl,
    });
    return normalizePhotonSearch(payload, { limit });
  }

  async function overpassNameSearch(query, bias, limit) {
    if (!bias) return [];
    const escaped = query.replace(/["\\]/g, ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').trim();
    if (!escaped) return [];
    const ql = `[out:json][timeout:8];nwr["name"~"${escaped}",i](around:50000,${bias.lat.toFixed(5)},${bias.lon.toFixed(5)});out center ${Math.min(limit, 5)};`;
    for (const endpoint of OVERPASS_UPSTREAMS) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 9000);
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': GEOCODE_USER_AGENT,
            Accept: 'application/json',
          },
          body: `data=${encodeURIComponent(ql)}`,
          signal: controller.signal,
        });
        if (!response.ok) continue;
        const payload = await readResponseJsonCapped(response, GEOCODE_MAX_BYTES);
        const results = normalizeOverpassSearch(payload, { limit });
        if (results.length) return results;
      } catch {
        /* try the next mirror */
      } finally {
        clearTimeout(timeoutId);
      }
    }
    return [];
  }

  async function fetchForwardGeocode(query, bias) {
    const limit = 5;
    const failures = [];
    let answered = false;
    try {
      const results = await nominatimSearch(query, bias, limit);
      answered = true;
      if (results.length) return { provider: 'nominatim', results, detail: null };
      failures.push('nominatim: no results');
    } catch (error) {
      failures.push(`nominatim: ${error?.message || 'failed'}`);
    }
    try {
      const results = await photonSearch(query, bias, limit);
      answered = true;
      if (results.length) return { provider: 'photon', results, detail: null };
      failures.push('photon: no results');
    } catch (error) {
      failures.push(`photon: ${error?.message || 'failed'}`);
    }
    if (bias) {
      try {
        const results = await overpassNameSearch(query, bias, limit);
        if (results.length) return { provider: 'overpass', results, detail: null };
      } catch {
        /* fall through */
      }
    }
    // Every upstream errored (not merely "no match"): surface the failure so
    // the handler can serve a STALE cache entry or a 503 — never a 200 empty
    // payload that looks like "no such place".
    if (!answered) throw new Error(`All geocoders failed: ${failures.join('; ') || 'no upstream'}`);
    return { provider: null, results: [], detail: failures.join('; ') || null };
  }

  async function fetchReverseGeocode(lat, lon) {
    let answered = false;
    try {
      const params = new URLSearchParams({
        format: 'jsonv2',
        lat: lat.toFixed(5),
        lon: lon.toFixed(5),
        zoom: '14',
        addressdetails: '1',
        'accept-language': 'en',
      });
      const payload = await withNominatimSlot(() => fetchRegionalJson(`${NOMINATIM_REVERSE_URL}?${params}`, {
        headers: geocodeHeaders(),
        timeoutMs: 8000,
        maxBytes: GEOCODE_MAX_BYTES,
        fetchImpl,
      }));
      answered = true;
      const place = normalizeNominatimReverse(payload);
      if (place) return place;
    } catch {
      /* fall through to Photon */
    }
    try {
      const params = new URLSearchParams({ lat: lat.toFixed(5), lon: lon.toFixed(5), limit: '1', lang: 'en' });
      const payload = await fetchRegionalJson(`${PHOTON_REVERSE_URL}?${params}`, {
        headers: geocodeHeaders(),
        timeoutMs: 8000,
        maxBytes: GEOCODE_MAX_BYTES,
        fetchImpl,
      });
      answered = true;
      return normalizePhotonReverse(payload, { lat, lon });
    } catch {
      if (!answered) throw new Error('All reverse geocoders failed');
      return null;
    }
  }

  function sendJson(res, statusCode, body, extraHeaders = {}) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(JSON.stringify(body));
  }

  async function handleForward(url, res) {
    const rawQuery = url.searchParams.get('q') ?? url.searchParams.get('query') ?? '';
    const query = rawQuery
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, GEOCODE_MAX_QUERY_LENGTH);
    if (!query) {
      sendJson(res, 400, { error: 'q query param required', results: [] });
      return;
    }
    const bias = geocodeBiasFromParams(url.searchParams);
    const limit = clampInt(url.searchParams.get('limit'), 1, GEOCODE_MAX_RESULTS, 5);
    const biasKey = bias ? `${bias.lat.toFixed(2)},${bias.lon.toFixed(2)}` : '';
    const key = `f|${query.toLowerCase()}|${biasKey}`;
    const nowMs = now();
    const cached = cache.get(key);
    if (cached && nowMs - cached.cachedAt <= GEOCODE_CACHE_MS) {
      sendJson(res, 200, { ...cached.payload, results: cached.payload.results.slice(0, limit) }, {
        'Cache-Control': 'public, max-age=300',
        'X-Geocode-Cache': 'HIT',
      });
      return;
    }
    const request = coalesceProxyRequest(inFlight, key, async () => {
      const outcome = await fetchForwardGeocode(query, bias);
      const payload = {
        query,
        provider: outcome.provider,
        attribution: GEOCODE_ATTRIBUTION,
        fetchedAt: now(),
        results: outcome.results,
        ...(outcome.results.length ? {} : { detail: outcome.detail }),
      };
      if (outcome.results.length) {
        cache.set(key, { payload, cachedAt: now() });
        trimGeocodeCache();
      }
      return payload;
    });
    try {
      const payload = await request.promise;
      sendJson(res, 200, { ...payload, results: payload.results.slice(0, limit) }, {
        'Cache-Control': 'public, max-age=300',
        'X-Geocode-Cache': request.shared ? 'INFLIGHT' : 'MISS',
      });
    } catch (error) {
      console.warn('[geocode] forward lookup failed:', error?.message || error);
      if (cached && nowMs - cached.cachedAt <= GEOCODE_STALE_MS) {
        sendJson(res, 200, { ...cached.payload, stale: true, results: cached.payload.results.slice(0, limit) }, {
          'X-Geocode-Cache': 'STALE',
        });
        return;
      }
      sendJson(res, 503, { error: 'Geocoder temporarily unavailable', results: [] });
    }
  }

  async function handleReverse(url, res) {
    const lat = requiredFiniteQueryNumber(url.searchParams, 'lat');
    const lon = requiredFiniteQueryNumber(url.searchParams, 'lon');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)
      || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      sendJson(res, 400, { error: 'Valid lat and lon query params are required' });
      return;
    }
    const key = `r|${lat.toFixed(4)},${lon.toFixed(4)}`;
    const nowMs = now();
    const cached = cache.get(key);
    if (cached && nowMs - cached.cachedAt <= GEOCODE_REVERSE_CACHE_MS) {
      sendJson(res, 200, cached.payload, { 'Cache-Control': 'public, max-age=3600', 'X-Geocode-Cache': 'HIT' });
      return;
    }
    const request = coalesceProxyRequest(inFlight, key, async () => {
      const place = await fetchReverseGeocode(lat, lon);
      const payload = place
        ? { ...place, fetchedAt: now() }
        : {
          lat, lon, label: null, name: null, address: null,
          provider: null, attribution: GEOCODE_ATTRIBUTION, fetchedAt: now(),
        };
      cache.set(key, { payload, cachedAt: now() });
      trimGeocodeCache();
      return payload;
    });
    try {
      const payload = await request.promise;
      sendJson(res, 200, payload, {
        'Cache-Control': 'public, max-age=3600',
        'X-Geocode-Cache': request.shared ? 'INFLIGHT' : 'MISS',
      });
    } catch (error) {
      console.warn('[geocode] reverse lookup failed:', error?.message || error);
      if (cached && nowMs - cached.cachedAt <= GEOCODE_STALE_MS) {
        sendJson(res, 200, { ...cached.payload, stale: true }, { 'X-Geocode-Cache': 'STALE' });
        return;
      }
      sendJson(res, 503, { error: 'Geocoder temporarily unavailable' });
    }
  }

  function install(middlewares) {
    middlewares.use('/api/geocode', async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }
      if (!allowRequest(clientKey(req))) {
        sendJson(res, 429, { error: 'Rate limit exceeded', results: [] }, { 'Retry-After': '10' });
        return;
      }
      const incoming = new URL(req.url || '', 'http://localhost');
      // Sub-route handled before the forward search: the mount prefix-matches
      // every subpath, so /api/geocode/reverse would otherwise be answered as
      // a forward lookup with no `q`.
      if (incoming.pathname === '/reverse' || incoming.pathname.startsWith('/reverse/')) {
        await handleReverse(incoming, res);
        return;
      }
      await handleForward(incoming, res);
    });
  }

  return {
    name: 'geocode-proxy',
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}
