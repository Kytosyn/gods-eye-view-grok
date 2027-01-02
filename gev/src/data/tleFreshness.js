// @ts-nocheck
/**
 * Honest freshness labels for the satellites layer.
 *
 * The CelesTrak proxy (`/api/celestrak/<group>`) answers 200 from four
 * different places: a fresh cache entry (`x-tle-cache: HIT`), a live upstream
 * fetch (`MISS`), a stale disk cache entry when upstream is unreachable
 * (`STALE-ERROR`) and the bundled TLE snapshot (`BUNDLED-FALLBACK`, with
 * `x-tle-snapshot: <fetched_at>` and `x-tle-age-seconds`). Only the first two
 * are "now" data. Serving the bundled snapshot is the right call during a
 * CelesTrak outage, but the layer row must not then claim the catalog is
 * current — this module turns the degraded response headers into one honest
 * age/staleness line for the layer chip.
 *
 * Pure: no Cesium, no DOM, no fetch — unit-tested in tleFreshness.test.mjs.
 *
 * @module tleFreshness
 */

/** `x-tle-cache` values the proxy emits. */
export const TLE_CACHE_STATUS = Object.freeze({
  hit: 'HIT',
  miss: 'MISS',
  stale: 'STALE-ERROR',
  bundled: 'BUNDLED-FALLBACK',
  none: 'NONE',
});

/**
 * Parse the proxy's `x-tle-age-seconds` header. Returns a non-negative integer
 * number of seconds, or null when the header is absent/garbage.
 *
 * @param {string|number|null|undefined} raw
 * @returns {number|null}
 */
export function parseTleAgeSeconds(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

/**
 * Short human age: `42 s`, `12 min`, `3 h`, `3 h 20 min`, `2 d 4 h`.
 *
 * @param {number|null|undefined} seconds
 * @returns {string|null}
 */
export function formatTleAge(seconds) {
  const s = parseTleAgeSeconds(seconds);
  if (s === null) return null;
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const remMin = m % 60;
  if (h < 48) return remMin ? `${h} h ${remMin} min` : `${h} h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH ? `${d} d ${remH} h` : `${d} d`;
}

/**
 * `2026-12-31T23:49:13.190Z` → `2026-12-31 23:49 UTC`; null when unparseable.
 *
 * @param {string|null|undefined} iso
 * @returns {string|null}
 */
export function formatTleSnapshotTime(iso) {
  if (typeof iso !== 'string' || !iso.trim()) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} `
    + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/**
 * Classify one `/api/celestrak/<group>` response by its headers.
 *
 * @param {{cacheStatus?: string|null, snapshot?: string|null, ageSeconds?: string|number|null}} [headers]
 * @returns {{kind:'live'|'bundled'|'stale'|'none', snapshot:string|null, ageSeconds:number|null}}
 */
export function tleResponseFreshness({ cacheStatus, snapshot, ageSeconds } = {}) {
  const status = typeof cacheStatus === 'string' ? cacheStatus.trim().toUpperCase() : '';
  const age = parseTleAgeSeconds(ageSeconds);
  const snap = typeof snapshot === 'string' && snapshot.trim() ? snapshot.trim() : null;
  if (status === TLE_CACHE_STATUS.bundled) return { kind: 'bundled', snapshot: snap, ageSeconds: age };
  if (status === TLE_CACHE_STATUS.stale) return { kind: 'stale', snapshot: null, ageSeconds: age };
  if (status === TLE_CACHE_STATUS.none) return { kind: 'none', snapshot: null, ageSeconds: null };
  return { kind: 'live', snapshot: null, ageSeconds: null };
}

/**
 * Turn the per-group freshness of one refresh into the layer's honest label.
 * Returns null when every group came from live/cached data (nothing to say).
 *
 * - any BUNDLED-FALLBACK → `bundled TLE snapshot from <UTC> (<age> old)` — the
 *   snapshot is what renders, so the label names when it was fetched.
 * - otherwise any STALE-ERROR → `cached TLEs (<age> old)` — the last good
 *   upstream fetch is older than the TLE TTL and upstream is unreachable.
 *
 * @param {Array<{kind?:string, snapshot?:string|null, ageSeconds?:number|null}>} entries
 * @returns {{kind:'bundled'|'stale', text:string, ageSeconds:number|null, snapshot:string|null}|null}
 */
export function summarizeTleFreshness(entries = []) {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
  const bundled = list.filter((e) => e.kind === 'bundled');
  const stale = list.filter((e) => e.kind === 'stale');

  if (bundled.length) {
    const snapshot = bundled.map((e) => e.snapshot).find(Boolean) || null;
    const ages = bundled.map((e) => parseTleAgeSeconds(e.ageSeconds)).filter((v) => v !== null);
    const ageSeconds = ages.length ? Math.max(...ages) : null;
    const when = formatTleSnapshotTime(snapshot);
    const age = formatTleAge(ageSeconds);
    const parts = ['bundled TLE snapshot'];
    if (when) parts.push(`from ${when}`);
    if (age) parts.push(`(${age} old)`);
    return {
      kind: 'bundled',
      text: parts.join(' '),
      ageSeconds,
      snapshot,
    };
  }

  if (stale.length) {
    const ages = stale.map((e) => parseTleAgeSeconds(e.ageSeconds)).filter((v) => v !== null);
    const ageSeconds = ages.length ? Math.max(...ages) : null;
    const age = formatTleAge(ageSeconds);
    return {
      kind: 'stale',
      text: age ? `cached TLEs (${age} old)` : 'cached TLEs older than the 6 h TLE TTL',
      ageSeconds,
      snapshot: null,
    };
  }

  return null;
}
