// @ts-nocheck
/**
 * CelesTrak GP/TLE proxy: GET /api/celestrak/<group>.
 *
 * Extracted from gev/vite.config.js (CoS review cycle 3, card t_fe0ce3de) so
 * the HTTP contract — cache states, the bundled-snapshot fallback and the edge
 * Cache-Control headers — can be tested deterministically over HTTP without a
 * Vite server or live network (see celestrakProxy.test.mjs). Vite registers
 * the same handler for dev/preview and gev/connect-adapter.mjs reuses it for
 * the production Nitro /api bridge.
 *
 * Upstream: https://celestrak.org/NORAD/elements/gp.php?GROUP=<group>&FORMAT=tle
 *
 * Fallback order on every request:
 *   1. fresh memory/disk cache (< TLE_TTL_MS)            → 200, x-tle-cache: HIT
 *   2. refresh upstream (single-flight per group)        → 200, x-tle-cache: MISS
 *   3. stale cache entry (upstream failed/throttled)     → 200, x-tle-cache: STALE-ERROR
 *   4. bundled snapshot in gev/src/data/tleFallback/     → 200, x-tle-cache: BUNDLED-FALLBACK
 *                                                          + x-tle-snapshot: <fetched_at>
 *   5. nothing for this group                            → 502, x-tle-cache: NONE
 *
 * CelesTrak throttles GP data per IP on a 2-hour window and answers HTTP 403
 * "GP data has not updated since your last successful download…" for any group
 * that IP already downloaded. Shared serverless egress IPs hit this constantly,
 * so a cold instance with an empty ephemeral cache used to serve 502 and the
 * satellite layer went empty. Now:
 *   - a 403 whose body carries that throttle sentence sets a per-group backoff
 *     (until the next 2-hour update named in the body, clamped to [1 min, 2 h]);
 *     requests during the backoff skip upstream entirely and serve cache/snapshot;
 *   - the six core CATALOG_GROUPS are bundled as a committed snapshot
 *     (804 TLEs / ~130 KB), so a throttled or unreachable CelesTrak still yields
 *     200 BUNDLED-FALLBACK. `starlink` (dense, ~1.7 MB) and `active` (launch
 *     lookup, ~2.6 MB) are NOT bundled — for them a throttled cold instance
 *     stays an honest 502 with `x-tle-cache: NONE` and a clear body.
 *
 * 200 responses carry `Cache-Control: public, max-age=…, s-maxage=…,
 * stale-while-revalidate=…` (edgeCacheControl in proxyHttp.js): `s-maxage` is
 * the TLE TTL (6 h) for live data and a shorter 10 min for degraded
 * (STALE-ERROR / BUNDLED-FALLBACK) responses so one upstream fetch per group is
 * shared across Vercel edge instances/viewers without pinning fallbacks.
 *
 * @module celestrakProxy
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { gevCacheDir } from './cacheRoot.js';
import { guardKeylessProxy, makeKeylessProxyLimiter } from './keylessProxyGuard.js';
import { edgeCacheControl } from './proxyHttp.js';
import { TLE_FALLBACK_SNAPSHOT, TLE_FALLBACK_TLES } from './tleFallbackBundle.js';

/** Client-visible TLE cache TTL: CelesTrak asks for ≤ 1 fetch / 2 h; 6 h is safe. */
export const TLE_TTL_MS = 6 * 3600_000;
/** CelesTrak GP data updates once every 2 hours (throttle window). */
export const TLE_THROTTLE_WINDOW_MS = 2 * 60 * 60_000;
/** Fallback throttle backoff when the 403 body doesn't name a last-download time. */
export const TLE_THROTTLE_BACKOFF_MS = 30 * 60_000;
/** A 403 body with this sentence means "you already downloaded this group recently". */
export const TLE_THROTTLE_RE = /has not updated since your last successful download/i;
const THROTTLE_LAST_DOWNLOAD_RE = /at (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) UTC/;
export const TLE_UPSTREAM_URL = 'https://celestrak.org/NORAD/elements/gp.php';
/**
 * Outbound User-Agent for CelesTrak — `GodsEyeView/0.1 (celestrak-proxy;
 * +<Kytosyn repo>)`. Same shape as GEOCODE_USER_AGENT / DIGITRAFFIC_USER_AGENT
 * on main; when the shared outboundIdentity module (open PR #10) lands this
 * folds into `userAgent('celestrak-proxy')`.
 */
export const TLE_UPSTREAM_USER_AGENT = 'GodsEyeView/0.1 (celestrak-proxy; +https://github.com/Kytosyn/gods-eye-view-grok)';

/** Edge cache lifetimes: live TLEs for the full cache TTL, degraded shorter. */
export const LIVE_CACHE_CONTROL = edgeCacheControl({
  maxAge: 600,
  sMaxAge: TLE_TTL_MS / 1000,
  staleWhileRevalidate: 24 * 3600,
});
export const DEGRADED_CACHE_CONTROL = edgeCacheControl({
  maxAge: 120,
  sMaxAge: 600,
  staleWhileRevalidate: 3600,
});
const NO_STORE = 'no-store';

/**
 * Next time the upstream throttle for a group may lift, derived from the 403
 * body's "at YYYY-MM-DD HH:MM:SS UTC" last-download timestamp + 2 h + 1 min
 * margin. Clamped to [now + 1 min, now + 2 h]; falls back to
 * now + TLE_THROTTLE_BACKOFF_MS when unparseable.
 */
export function throttleRetryAt(bodyText, now) {
  const minUntil = now + 60_000;
  const maxUntil = now + TLE_THROTTLE_WINDOW_MS;
  const match = THROTTLE_LAST_DOWNLOAD_RE.exec(String(bodyText || ''));
  if (match) {
    const lastDownloadMs = Date.parse(`${match[1].replace(' ', 'T')}Z`);
    if (Number.isFinite(lastDownloadMs)) {
      const nextUpdate = lastDownloadMs + TLE_THROTTLE_WINDOW_MS + 60_000;
      return Math.min(maxUntil, Math.max(minUntil, nextUpdate));
    }
  }
  return Math.min(maxUntil, now + TLE_THROTTLE_BACKOFF_MS);
}

/**
 * Build the Vite plugin (also consumed by gev/connect-adapter.mjs) around one
 * CelesTrak cache + throttle state.
 *
 * @param {object} [options]
 * @param {Function} [options.fetchImpl] Upstream fetch (default: global fetch).
 * @param {() => number} [options.now] Clock for TTL/throttle checks.
 * @param {string} [options.cacheDir] Disk cache directory (default gevCacheDir()).
 * @param {{snapshot: object, tles: Record<string, string>}} [options.fallback]
 *   Bundled snapshot (default: tleFallbackBundle.js generated by
 *   `npm run refresh:tle`).
 * @param {{warn: Function}} [options.log] Logger (default console).
 */
export function createCelestrakProxy({
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  cacheDir = gevCacheDir(),
  fallback = { snapshot: TLE_FALLBACK_SNAPSHOT, tles: TLE_FALLBACK_TLES },
  log = console,
} = {}) {
  const mem = new Map(); // group -> { at: epochMs, body: string }
  const inflight = new Map(); // group -> Promise<{at, body}|null>
  const throttleUntil = new Map(); // group -> epochMs the upstream backoff ends

  const diskPath = (group) => path.join(cacheDir, `celestrak-${group}.json`);

  async function readDisk(group) {
    try {
      const parsed = JSON.parse(await fsp.readFile(diskPath(group), 'utf8'));
      if (typeof parsed?.body === 'string' && Number.isFinite(parsed?.at)) return parsed;
    } catch { /* no disk cache yet */ }
    return null;
  }

  async function writeDisk(group, entry) {
    try {
      await fsp.mkdir(cacheDir, { recursive: true });
      await fsp.writeFile(diskPath(group), JSON.stringify(entry), 'utf8');
    } catch (err) {
      log.warn(`[celestrak-proxy] cache write failed for ${group}:`, err?.message || err);
    }
  }

  async function fetchUpstream(group) {
    const url = new URL(TLE_UPSTREAM_URL);
    url.searchParams.set('GROUP', group);
    url.searchParams.set('FORMAT', 'tle');
    const res = await fetchImpl(url.toString(), {
      signal: AbortSignal.timeout(20000),
      // CelesTrak 403s bulk groups (e.g. `active`) unless the request carries a
      // descriptive User-Agent with a contact point.
      headers: { 'User-Agent': TLE_UPSTREAM_USER_AGENT },
    });
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 1024);
      } catch { /* body unreadable — status is enough */ }
      // CelesTrak wraps the 403 throttle sentence at ~70 columns
      // ("…your last successful\r\ndownload of GROUP=…"), so collapse all
      // whitespace before matching or the sentence never matches.
      const flat = detail.replace(/\s+/g, ' ').trim();
      const err = new Error(`HTTP ${res.status}`);
      err.upstreamStatus = res.status;
      // 403 + "has not updated since your last successful download" = CelesTrak
      // per-IP 2-hour throttle, not an outage: back the group off instead of
      // retrying on every request.
      if (res.status === 403 && TLE_THROTTLE_RE.test(flat)) {
        err.throttled = true;
        err.retryAt = throttleRetryAt(flat, now());
        err.upstreamDetail = flat.slice(0, 240);
      }
      throw err;
    }
    const body = await res.text();
    // An upstream error page parses to zero TLEs — treat as failure, keep cache.
    if (!/^1 /m.test(body)) throw new Error('no TLE lines in response');
    return { at: now(), body };
  }

  /** Bundled snapshot entry for the group, if one was committed. */
  function fallbackEntry(group, nowMs) {
    const body = fallback?.tles?.[group];
    if (typeof body !== 'string' || !body.length) return null;
    const fetchedAt = fallback?.snapshot?.fetched_at || 'unknown';
    const fetchedMs = Date.parse(fetchedAt);
    const ageSeconds = Number.isFinite(fetchedMs)
      ? Math.max(0, Math.round((nowMs - fetchedMs) / 1000))
      : undefined;
    return { body, fetchedAt, ageSeconds };
  }

  return {
    name: 'celestrak-proxy',
    configureServer(server) {
      // Per-mount rate limit (keylessProxyGuard): 60/min per client, 300/min
      // global, mirroring every other keyless proxy mount.
      const rateLimiter = makeKeylessProxyLimiter('/api/celestrak');
      server.middlewares.use('/api/celestrak', async (req, res) => {
        if (!guardKeylessProxy('/api/celestrak', req, res, rateLimiter)) return;
        const group = String(req.url || '').replace(/^\//, '').split('?')[0];
        if (!/^[a-z0-9-]+$/i.test(group)) {
          res.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': NO_STORE });
          res.end('invalid group');
          return;
        }
        const send = (status, body, cacheStatus, { cacheControl = NO_STORE, snapshot, ageSeconds } = {}) => {
          // Guard against a double-send (e.g. a throw AFTER a response already
          // went out routing into the catch's send): writeHead after headersSent
          // throws "Cannot set headers after they are sent".
          if (res.headersSent) return;
          const headers = {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': cacheControl,
            'x-tle-cache': cacheStatus,
          };
          if (snapshot) headers['x-tle-snapshot'] = snapshot;
          // Honest age of degraded bodies: seconds since the bundled snapshot
          // was fetched (BUNDLED-FALLBACK) or since the stale cache entry was
          // written (STALE-ERROR). The browser turns this into the layer's
          // "stale / snapshot N old" label instead of claiming "just now".
          if (Number.isFinite(ageSeconds)) headers['x-tle-age-seconds'] = String(Math.max(0, Math.round(ageSeconds)));
          res.writeHead(status, headers);
          res.end(body);
        };
        try {
          const nowMs = now();
          let entry = mem.get(group);
          if (!entry) {
            entry = await readDisk(group);
            if (entry) mem.set(group, entry);
          }
          if (entry && nowMs - entry.at < TLE_TTL_MS) {
            send(200, entry.body, 'HIT', { cacheControl: LIVE_CACHE_CONTROL });
            return;
          }

          // Degraded serving: stale cache first, then the bundled snapshot, then
          // nothing (caller emits the honest 502).
          const serveDegraded = () => {
            if (entry) {
              send(200, entry.body, 'STALE-ERROR', {
                cacheControl: DEGRADED_CACHE_CONTROL,
                ageSeconds: (nowMs - entry.at) / 1000,
              });
              return true;
            }
            const bundled = fallbackEntry(group, nowMs);
            if (bundled) {
              send(200, bundled.body, 'BUNDLED-FALLBACK', {
                cacheControl: DEGRADED_CACHE_CONTROL,
                snapshot: bundled.fetchedAt,
                ageSeconds: bundled.ageSeconds,
              });
              return true;
            }
            return false;
          };

          // Inside a CelesTrak throttle backoff: don't touch upstream at all.
          const backoffUntil = throttleUntil.get(group) || 0;
          if (nowMs < backoffUntil) {
            if (serveDegraded()) return;
            send(
              502,
              `celestrak upstream throttled and no cache or bundled snapshot available for group "${group}"`,
              'NONE'
            );
            return;
          }

          // Stale or missing → refresh, single-flight per group.
          if (!inflight.has(group)) {
            inflight.set(
              group,
              fetchUpstream(group)
                .then(async (fresh) => {
                  mem.set(group, fresh);
                  throttleUntil.delete(group);
                  await writeDisk(group, fresh);
                  return fresh;
                })
                .catch((err) => {
                  if (err?.throttled) {
                    const retryAt = Number.isFinite(err.retryAt)
                      ? err.retryAt
                      : now() + TLE_THROTTLE_BACKOFF_MS;
                    throttleUntil.set(group, retryAt);
                    log.warn(
                      `[celestrak-proxy] ${group} upstream 403 throttle — backing off until `
                        + `${new Date(retryAt).toISOString()}; serving cache/snapshot if any`
                    );
                  } else {
                    log.warn(
                      `[celestrak-proxy] ${group} refresh failed (${err?.message || err}) — serving cache/snapshot if any`
                    );
                  }
                  return null;
                })
                .finally(() => inflight.delete(group))
            );
          }
          const fresh = await inflight.get(group);
          if (fresh) {
            send(200, fresh.body, 'MISS', { cacheControl: LIVE_CACHE_CONTROL });
          } else if (serveDegraded()) {
            // STALE-ERROR or BUNDLED-FALLBACK already sent.
          } else {
            const throttled = throttleUntil.has(group);
            send(
              502,
              throttled
                ? `celestrak upstream throttled and no cache or bundled snapshot available for group "${group}"`
                : `celestrak fetch failed and no cache or bundled snapshot available for group "${group}"`,
              'NONE'
            );
          }
        } catch (err) {
          send(500, `celestrak proxy error: ${err?.message || err}`, 'ERROR');
        }
      });
    },
  };
}
