// @ts-nocheck
/**
 * Per-mount rate limits for the keyless upstream proxies (Stage 3 — Deploy).
 *
 * The keyless proxies in `gev/vite.config.js` forward to public upstreams that
 * rate-limit per client IP: OpenSky anonymous credits are scarce, CelesTrak
 * asks clients not to re-fetch GP data inside its update window, Digitraffic
 * AIS is a public feed, and the rest are community services. On the public
 * Vercel deployment every serverless invocation egresses from the shared
 * project IPs, so one caller hammering a proxy degrades the layer for every
 * viewer. Each mount therefore gets a fixed 60 s window: `max` requests per
 * viewer and a `globalMax` backstop across all viewers so a single host cannot
 * starve the rest.
 *
 * The bucket key is `clientKey(req)` (`gev/src/data/proxyHttp.js`), which is
 * deployment-aware: on a deployed Vercel function (`VERCEL` set) it is the
 * client IP Vercel writes at the edge (`x-vercel-forwarded-for`, then
 * `x-real-ip` — both platform-overwritten, never `x-forwarded-for`), because
 * the socket peer there is the shared Vercel edge address for every viewer.
 * Locally (Vite dev/preview, tests) it is the socket peer address. With no
 * usable platform header on Vercel it falls back to the socket key rather than
 * a shared constant.
 *
 * Over-limit: HTTP 429 `{ error: 'rate limit exceeded' }` with
 * `Retry-After: 10` (same shape as the `/api/geocode` proxy). Under-limit the
 * handler runs unchanged, including its cache HIT/MISS headers.
 *
 * @module keylessProxyGuard
 */
import { clientKey, makeRateLimiter } from './proxyHttp.js';

/** Fixed rate-limit window shared by every keyless proxy mount. */
export const KEYLESS_PROXY_WINDOW_MS = 60_000;
/** Seconds advertised in `Retry-After` on a 429. */
export const KEYLESS_PROXY_RETRY_AFTER_SECONDS = 10;
/** Body sent with the 429 (kept in sync with the /api/geocode proxy shape). */
export const KEYLESS_PROXY_RATE_LIMIT_BODY = Object.freeze({ error: 'rate limit exceeded' });

/**
 * Requests per 60 s window per mount: `max` per client key, `globalMax` across
 * all clients. Values are modest because the browser already caches upstream
 * payloads; these are abuse backstops, not throughput targets.
 */
export const KEYLESS_PROXY_LIMITS = Object.freeze({
  // OpenSky anonymous credits are per-IP; the proxy's own credit governor
  // still applies on top of this limiter.
  '/api/opensky': Object.freeze({ max: 60, globalMax: 180 }),
  // CelesTrak asks clients not to re-fetch GP data inside its update window.
  // 60/min (not 120): a cold browser load fetches six groups once and the
  // proxy caches them for 6 h; 60/min still leaves ample headroom while the
  // 65-request acceptance loop trips at the 61st request. globalMax keeps the
  // 5:1 ratio from the suggested table (120/600 → 60/300).
  '/api/celestrak': Object.freeze({ max: 60, globalMax: 300 }),
  '/api/launches': Object.freeze({ max: 60, globalMax: 180 }),
  '/api/adsblol/mil': Object.freeze({ max: 60, globalMax: 180 }),
  '/api/adsbdb': Object.freeze({ max: 60, globalMax: 180 }),
  '/api/ais-live': Object.freeze({ max: 60, globalMax: 180 }),
  '/api/terrain/heights': Object.freeze({ max: 120, globalMax: 400 }),
  '/api/gbfs': Object.freeze({ max: 60, globalMax: 180 }),
  '/api/cctv': Object.freeze({ max: 60, globalMax: 180 }),
  // Track backfill proxies hit the same two credit-limited upstreams as
  // /api/opensky and /api/adsblol/mil; without their own limits they would be
  // a bypass around the mounts above.
  '/api/opensky-track': Object.freeze({ max: 60, globalMax: 180 }),
  '/api/adsblol/trace': Object.freeze({ max: 60, globalMax: 180 }),
});

/**
 * Look up the configured limit for a mount, throwing on a typo so a proxy can
 * never silently fall back to an unthrottled handler.
 *
 * @param {string} mount
 * @param {Record<string, {max:number, globalMax:number}>} [table]
 * @returns {{max:number, globalMax:number}}
 */
export function keylessProxyLimit(mount, table = KEYLESS_PROXY_LIMITS) {
  const limit = table[mount];
  if (!limit) throw new Error(`no keyless proxy rate limit configured for ${mount}`);
  return limit;
}

/**
 * Build the fixed-window limiter for one keyless proxy mount. Call once per
 * plugin instance (dev server / collected production middleware stack) so each
 * server owns its own counters.
 *
 * @param {string} mount
 * @param {{windowMs?:number, table?:Record<string,{max:number,globalMax:number}>, limiterFactory?:Function}} [options]
 * @returns {(key:string)=>boolean}
 */
export function makeKeylessProxyLimiter(mount, {
  windowMs = KEYLESS_PROXY_WINDOW_MS,
  table = KEYLESS_PROXY_LIMITS,
  limiterFactory = makeRateLimiter,
} = {}) {
  const { max, globalMax } = keylessProxyLimit(mount, table);
  return limiterFactory({ windowMs, max, globalMax });
}

/**
 * Gate an inbound keyless proxy request through its mount's limiter. Returns
 * `true` when the request may proceed; otherwise writes the 429 response
 * (`{ error: 'rate limit exceeded' }`, `Retry-After: 10`) and returns `false`.
 *
 * @param {string} mount - registry key, e.g. '/api/opensky'
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {(key:string)=>boolean} limiter
 * @returns {boolean}
 */
export function guardKeylessProxy(mount, req, res, limiter) {
  if (typeof limiter !== 'function') {
    throw new Error(`guardKeylessProxy(${mount}): a rate limiter is required`);
  }
  if (limiter(clientKey(req))) return true;
  res.statusCode = 429;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Retry-After', String(KEYLESS_PROXY_RETRY_AFTER_SECONDS));
  res.end(JSON.stringify(KEYLESS_PROXY_RATE_LIMIT_BODY));
  return false;
}
