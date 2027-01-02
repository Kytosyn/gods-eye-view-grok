// @ts-nocheck
/**
 * Multi-source live AIS: source registry, bounded subscription regions and
 * MMSI de-duplication.
 *
 * `/api/ais-live` combines three public AIS upstreams. Each upstream has its
 * own free-plan limits, so this module owns the pure rules that keep every
 * subscription inside them:
 *
 *   - Open Waters AIS (AISStream-compatible WebSocket): subscription area up
 *     to 400 square degrees (~20 by 20 degrees) or 50 specific vessels, 2
 *     streams, 50 messages/second on the free personal plan.
 *   - Pelyr (REST + WebSocket): 10 bounding boxes totalling 3.5 million km²,
 *     2 REST requests/minute, 1,000 vessels per REST response on Free.
 *   - Fintraffic Digitraffic (keyless REST, Baltic Sea) — no region limit,
 *     fixed coverage.
 *
 * Pure module (no I/O, no Node builtins) so the rules are unit-testable.
 *
 * @module aisSources
 */

export const OPEN_WATERS_SOURCE_ID = 'openwaters';
export const PELYR_SOURCE_ID = 'pelyr';
export const DIGITRAFFIC_SOURCE_ID = 'digitraffic';
export const AISSTREAM_SOURCE_ID = 'aisstream';

export const OPEN_WATERS_SOURCE_LABEL = 'Open Waters AIS';
export const PELYR_SOURCE_LABEL = 'Pelyr AIS';
export const DIGITRAFFIC_SOURCE_LABEL = 'Digitraffic Open AIS (Baltic Sea)';

/** De-duplication priority when two sources report the same MMSI at the same fix time. */
export const AIS_SOURCE_PRIORITY = Object.freeze([
  OPEN_WATERS_SOURCE_ID,
  PELYR_SOURCE_ID,
  DIGITRAFFIC_SOURCE_ID,
  AISSTREAM_SOURCE_ID,
]);

// ── Open Waters free-plan limits ────────────────────────────────────────────
/** Free personal plan: subscription area up to 400 square degrees. */
export const OPEN_WATERS_MAX_AREA_DEG2 = 400;
/** Free personal plan: about 20 by 20 degrees per subscription. */
export const OPEN_WATERS_MAX_SPAN_DEG = 20;
/** Viewer-centred subscription box (8 by 8 degrees = 64 sq deg). */
export const OPEN_WATERS_VIEWER_SPAN_DEG = 8;

/**
 * Bounded default subscription region: Singapore Strait and port waters
 * (1.0–1.6°N, 103.5–104.3°E — well inside the 400 sq deg limit).
 * @type {{label: string, south: number, west: number, north: number, east: number}}
 */
export const OPEN_WATERS_DEFAULT_REGION = Object.freeze({
  label: 'Singapore',
  south: 1.0,
  west: 103.5,
  north: 1.6,
  east: 104.3,
});

// ── Pelyr free-plan limits ──────────────────────────────────────────────────
export const PELYR_MAX_BOXES = 10;
export const PELYR_MAX_AREA_KM2 = 3_500_000;
export const PELYR_MAX_REST_VESSELS = 1000;
export const PELYR_REST_MIN_INTERVAL_MS = 30_000;

/** Mean Earth radius (km) for spherical rectangle area. */
const EARTH_RADIUS_KM = 6371.0088;
const MIN_SPAN_DEG = 0.01;

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Area of a lat/lon rectangle in square degrees (the unit Open Waters uses).
 * @param {{south: number, west: number, north: number, east: number}} region
 * @returns {number}
 */
export function regionAreaDeg2(region) {
  return Math.max(0, region.north - region.south) * Math.max(0, region.east - region.west);
}

/**
 * Area of a lat/lon rectangle on the sphere in km² (the unit Pelyr uses).
 * @param {{south: number, west: number, north: number, east: number}} region
 * @returns {number}
 */
export function regionAreaKm2(region) {
  const dLon = (region.east - region.west) * (Math.PI / 180);
  const sinSouth = Math.sin(region.south * (Math.PI / 180));
  const sinNorth = Math.sin(region.north * (Math.PI / 180));
  return Math.max(0, EARTH_RADIUS_KM * EARTH_RADIUS_KM * dLon * (sinNorth - sinSouth));
}

/**
 * Clamp a region so it honours the axis-aligned limits: valid lat/lon bounds,
 * no antimeridian crossing, at most `maxSpanDeg` per side and at most
 * `maxAreaDeg2` square degrees. The centre is preserved and the box is shifted
 * (never wrapped) away from ±180°.
 *
 * @param {{label?: string, south: number, west: number, north: number, east: number}} input
 * @param {{maxAreaDeg2?: number, maxSpanDeg?: number}} [limits]
 * @returns {{label: string, south: number, west: number, north: number, east: number}}
 */
export function clampRegion(input, { maxAreaDeg2 = OPEN_WATERS_MAX_AREA_DEG2, maxSpanDeg = OPEN_WATERS_MAX_SPAN_DEG } = {}) {
  const rawSouth = finiteNumber(input?.south);
  const rawNorth = finiteNumber(input?.north);
  const rawWest = finiteNumber(input?.west);
  const rawEast = finiteNumber(input?.east);
  const fallback = OPEN_WATERS_DEFAULT_REGION;
  if (rawSouth === null || rawNorth === null || rawWest === null || rawEast === null) {
    return { ...fallback };
  }
  let south = clamp(Math.min(rawSouth, rawNorth), -90, 90);
  let north = clamp(Math.max(rawSouth, rawNorth), -90, 90);
  let west = clamp(Math.min(rawWest, rawEast), -180, 180);
  let east = clamp(Math.max(rawWest, rawEast), -180, 180);

  let latSpan = Math.max(MIN_SPAN_DEG, north - south);
  let lonSpan = Math.max(MIN_SPAN_DEG, east - west);
  if (latSpan > maxSpanDeg) latSpan = maxSpanDeg;
  if (lonSpan > maxSpanDeg) lonSpan = maxSpanDeg;

  const area = latSpan * lonSpan;
  if (area > maxAreaDeg2) {
    const shrink = Math.sqrt(maxAreaDeg2 / area);
    latSpan = Math.max(MIN_SPAN_DEG, latSpan * shrink);
    lonSpan = Math.max(MIN_SPAN_DEG, lonSpan * shrink);
  }

  const latCentre = (south + north) / 2;
  const lonCentre = (west + east) / 2;
  south = clamp(latCentre - latSpan / 2, -90, 90);
  north = clamp(south + latSpan, -90, 90);
  south = north - latSpan;
  west = clamp(lonCentre - lonSpan / 2, -180, 180);
  east = west + lonSpan;
  if (east > 180) {
    east = 180;
    west = 180 - lonSpan;
  }

  const label = typeof input?.label === 'string' && input.label.trim()
    ? input.label.trim().slice(0, 80)
    : '';
  return {
    label: label || formatRegionBounds({ south, west, north, east }),
    south: round4(south),
    west: round4(west),
    north: round4(north),
    east: round4(east),
  };
}

/**
 * Clamp a region to a maximum area in km² (Pelyr Free: 3.5 million km²).
 * @param {{label?: string, south: number, west: number, north: number, east: number}} input
 * @param {number} [maxAreaKm2]
 * @returns {{label: string, south: number, west: number, north: number, east: number}}
 */
export function clampRegionKm2(input, maxAreaKm2 = PELYR_MAX_AREA_KM2) {
  let region = clampRegion(input, { maxAreaDeg2: 360 * 180, maxSpanDeg: 180 });
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const area = regionAreaKm2(region);
    if (area <= maxAreaKm2) break;
    const shrink = Math.sqrt(maxAreaKm2 / area);
    const latCentre = (region.south + region.north) / 2;
    const lonCentre = (region.west + region.east) / 2;
    const latSpan = Math.max(MIN_SPAN_DEG, (region.north - region.south) * shrink);
    const lonSpan = Math.max(MIN_SPAN_DEG, (region.east - region.west) * shrink);
    region = clampRegion({
      label: region.label,
      south: latCentre - latSpan / 2,
      north: latCentre + latSpan / 2,
      west: lonCentre - lonSpan / 2,
      east: lonCentre + lonSpan / 2,
    }, { maxAreaDeg2: 360 * 180, maxSpanDeg: 180 });
  }
  // Guarantee the hard limit even if the iterative shrink landed a hair over.
  while (regionAreaKm2(region) > maxAreaKm2) {
    const latCentre = (region.south + region.north) / 2;
    const lonCentre = (region.west + region.east) / 2;
    const latSpan = Math.max(MIN_SPAN_DEG, (region.north - region.south) * 0.95);
    const lonSpan = Math.max(MIN_SPAN_DEG, (region.east - region.west) * 0.95);
    region = clampRegion({
      label: region.label,
      south: latCentre - latSpan / 2,
      north: latCentre + latSpan / 2,
      west: lonCentre - lonSpan / 2,
      east: lonCentre + lonSpan / 2,
    }, { maxAreaDeg2: 360 * 180, maxSpanDeg: 180 });
  }
  return region;
}

function round4(value) {
  return Number(value.toFixed(4));
}

/**
 * Format the latitude/longitude bounds of a region for the UI:
 * e.g. `1.00–1.60°N, 103.50–104.30°E`.
 * @param {{south: number, west: number, north: number, east: number}} region
 * @returns {string}
 */
export function formatRegionBounds(region) {
  const lat = `${Math.abs(region.south).toFixed(2)}–${Math.abs(region.north).toFixed(2)}°${region.north >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(region.west).toFixed(2)}–${Math.abs(region.east).toFixed(2)}°${region.east >= 0 ? 'E' : 'W'}`;
  return `${lat}, ${lon}`;
}

/**
 * Human label for a region: its name plus bounds, e.g.
 * `Singapore (1.00–1.60°N, 103.50–104.30°E)`.
 * @param {{label?: string, south: number, west: number, north: number, east: number}} region
 * @returns {string}
 */
export function formatRegionLabel(region) {
  const bounds = formatRegionBounds(region);
  return region?.label && region.label !== bounds ? `${region.label} (${bounds})` : bounds;
}

/** Stable cache key for a region. */
export function regionKey(region) {
  return [region.south, region.west, region.north, region.east].map((value) => Number(value).toFixed(4)).join(',');
}

/** True when `inner` lies entirely inside `outer` (small tolerance for rounding). */
export function regionContains(outer, inner, tolerance = 0.011) {
  if (!outer || !inner) return false;
  return inner.south >= outer.south - tolerance
    && inner.north <= outer.north + tolerance
    && inner.west >= outer.west - tolerance
    && inner.east <= outer.east + tolerance;
}

/** True when two regions describe the same box. */
export function regionsEqual(a, b) {
  if (!a || !b) return false;
  return regionKey(a) === regionKey(b);
}

function readQueryValue(params, name) {
  if (!params) return null;
  if (typeof params.get === 'function') return params.get(name);
  if (typeof params === 'object' && name in params) return params[name];
  return null;
}

function formatPoint(lat, lon) {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
}

/**
 * The Open Waters subscription box to use for this viewer request.
 *
 * Priority:
 *   1. explicit viewer `lat`/`lon` (the browser sends the camera position) —
 *      a bounded box centred on the viewer;
 *   2. explicit `bbox=south,west,north,east` — clamped;
 *   3. the bounded Singapore default region.
 *
 * Every candidate is clamped to the free-plan limits (≤400 sq deg, ≤20° per
 * side) before it can become a subscription.
 *
 * @param {URLSearchParams|Object|null} searchParams
 * @returns {{label: string, south: number, west: number, north: number, east: number}}
 */
export function resolveViewerRegion(searchParams) {
  const lat = finiteNumber(readQueryValue(searchParams, 'lat'));
  const lon = finiteNumber(readQueryValue(searchParams, 'lon'));
  if (lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
    const half = OPEN_WATERS_VIEWER_SPAN_DEG / 2;
    return clampRegion({
      label: `Viewer ${formatPoint(lat, lon)}`,
      south: lat - half,
      north: lat + half,
      west: lon - half,
      east: lon + half,
    });
  }
  const bbox = String(readQueryValue(searchParams, 'bbox') || '').trim();
  if (bbox) {
    const parts = bbox.split(',').map((piece) => finiteNumber(piece));
    if (parts.length === 4 && parts.every((value) => value !== null)) {
      const [south, west, north, east] = parts;
      return clampRegion({ label: 'Requested region', south, west, north, east });
    }
  }
  return { ...OPEN_WATERS_DEFAULT_REGION };
}

/**
 * Parse an AISStream-style `[[[south, west], [north, east]], ...]` bounding
 * box list into one clamped region. Returns null when the value is not a
 * usable box list. Over-limit input clamps around the first box's centre.
 * @param {any} boxes
 * @returns {{label: string, south: number, west: number, north: number, east: number}|null}
 */
export function parseAisBoundingBoxes(boxes) {
  if (!Array.isArray(boxes) || !boxes.length) return null;
  const first = boxes[0];
  if (!Array.isArray(first) || first.length < 2) return null;
  const south = finiteNumber(first[0]?.[0]);
  const west = finiteNumber(first[0]?.[1]);
  const north = finiteNumber(first[1]?.[0]);
  const east = finiteNumber(first[1]?.[1]);
  if (south === null || west === null || north === null || east === null) return null;
  return clampRegion({ label: 'Subscription', south, west, north, east });
}

/**
 * AISStream/Open Waters subscription frame.
 * @param {{token: string, region: {south: number, west: number, north: number, east: number}, messageTypes: string[]}} input
 * @returns {{APIKey: string, BoundingBoxes: number[][][], FilterMessageTypes: string[]}}
 */
export function buildStreamSubscription({ token, region, messageTypes }) {
  const bounded = clampRegion(region);
  return {
    APIKey: token,
    BoundingBoxes: [[[bounded.south, bounded.west], [bounded.north, bounded.east]]],
    FilterMessageTypes: Array.isArray(messageTypes) ? [...messageTypes] : [],
  };
}

function rowFreshness(row) {
  const epoch = finiteNumber(row?.last_position_epoch);
  if (epoch !== null) return epoch;
  const updated = finiteNumber(row?._updatedAt);
  return updated !== null ? updated / 1000 : 0;
}

function sourceRank(sourceId) {
  const index = AIS_SOURCE_PRIORITY.indexOf(String(sourceId || ''));
  return index === -1 ? AIS_SOURCE_PRIORITY.length : index;
}

/**
 * De-duplicate vessel rows by MMSI.
 *
 * The freshest fix wins; equal fix times break the tie by source priority
 * (Open Waters → Pelyr → Digitraffic). Rows without an MMSI are kept as-is
 * (the client renders them unkeyed) and rows are returned newest-first.
 *
 * @param {Array<Object>} rows
 * @returns {Array<Object>}
 */
export function dedupeVesselsByMmsi(rows) {
  const winners = new Map();
  const unkeyed = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const mmsi = String(row.mmsi ?? '').trim();
    if (!mmsi) {
      unkeyed.push(row);
      continue;
    }
    const existing = winners.get(mmsi);
    if (!existing) {
      winners.set(mmsi, row);
      continue;
    }
    const freshDelta = rowFreshness(row) - rowFreshness(existing);
    const better = freshDelta > 0
      || (freshDelta === 0 && sourceRank(row.source) < sourceRank(existing.source));
    if (better) winners.set(mmsi, row);
  }
  const merged = [...winners.values(), ...unkeyed];
  merged.sort((a, b) => rowFreshness(b) - rowFreshness(a));
  return merged;
}

function overallStatus(sources) {
  if (sources.some((source) => source.status === 'live')) return 'live';
  if (sources.some((source) => source.status === 'stale')) return 'stale';
  if (sources.some((source) => ['connecting', 'idle'].includes(source.status))) return 'connecting';
  return 'down';
}

/**
 * Build the multi-source `/api/ais-live` payload from per-source collector
 * results. One failing source never hides the others: their rows still merge
 * and the per-source entries carry their own status/error.
 *
 * @param {{
 *   sources: Array<{id: string, label: string, status: string, region?: Object|null,
 *     rows?: Array<Object>, error?: string|null, attribution?: string, keyless?: boolean,
 *     lastMessageAt?: number|null, silentForMs?: number|null, reconnectAttempt?: number,
 *     nextAttemptAt?: number|null, staleAfterMs?: number|null, watchdog?: string}>,
 *   maxRows?: number,
 *   now?: number,
 * }} input
 * @returns {Object}
 */
export function buildMultiSourceAisPayload({ sources = [], maxRows = 12000, now = Date.now() } = {}) {
  const sourceEntries = [];
  const allRows = [];
  for (const source of sources) {
    const rows = Array.isArray(source.rows) ? source.rows : [];
    const sourceId = String(source.id || '');
    const sourceLabel = String(source.label || sourceId);
    const annotated = rows.map((row) => ({
      ...row,
      source: sourceId,
      sourceLabel,
    }));
    allRows.push(...annotated);
    const region = source.region || null;
    const regionLabel = region ? formatRegionLabel(region) : (source.coverage || null);
    sourceEntries.push({
      id: sourceId,
      label: sourceLabel,
      status: typeof source.status === 'string' ? source.status : 'down',
      region,
      coverage: regionLabel,
      attribution: typeof source.attribution === 'string' ? source.attribution : '',
      keyless: source.keyless === true,
      rowCount: annotated.length,
      error: source.error ?? null,
      lastMessageAt: source.lastMessageAt ?? null,
      silentForMs: source.silentForMs ?? null,
      reconnectAttempt: source.reconnectAttempt ?? 0,
      nextAttemptAt: source.nextAttemptAt ?? null,
      staleAfterMs: source.staleAfterMs ?? null,
      watchdog: source.watchdog || null,
    });
  }

  const deduped = dedupeVesselsByMmsi(allRows);
  const limit = Math.max(1, Math.floor(Number(maxRows) || 0) || 12000);
  const rows = deduped.slice(0, limit);
  const status = overallStatus(sourceEntries);
  const active = sourceEntries.filter((entry) => entry.status !== 'disabled' && entry.status !== 'missing-key' && entry.status !== 'missing-token');
  // The combined layer label names only sources that actually deliver: live, or
  // carrying rows. An unreachable source (e.g. Open Waters "unsupported" with 0
  // rows) must not make the layer read as if it contributed — its real status
  // is reported per source in `sources[]` and in the layer coverage notice.
  const contributing = sourceEntries.filter((entry) => entry.rowCount > 0 || entry.status === 'live');
  const labelList = contributing.length ? contributing : (active.length ? active : sourceEntries);
  const sourceLabel = labelList.map((entry) => entry.label).join(' + ') || 'Live AIS';
  // Combined attribution follows the same honesty rule as the label: credit
  // only sources that actually contributed to this response (live, or carrying
  // rows). When no source is delivering yet, fall back to the enabled sources
  // this deployment can serve (`active`), and never to a disabled or
  // unconfigured source — a response must not credit a source it is not
  // serving. Per-source `sources[].attribution` keeps every source's own credit
  // intact regardless of status.
  const attributionList = contributing.length ? contributing : active;
  const attribution = attributionList
    .map((entry) => entry.attribution)
    .filter(Boolean)
    .join('; ');
  const regionsText = sourceEntries
    .filter((entry) => entry.region)
    .map((entry) => `${entry.label}: ${entry.coverage}`)
    .join(' · ');
  return {
    rows,
    source: sourceLabel,
    sourceLabel,
    provider: sourceEntries.map((entry) => entry.id).join('+'),
    sources: sourceEntries,
    coverage: {
      region: regionsText || 'Multiple regions',
      keyless: false,
      note: null,
    },
    attribution,
    status,
    error: status === 'live'
      ? null
      : sourceEntries.find((entry) => entry.error)?.error || 'No AIS source is delivering data',
    refreshing: status !== 'live',
    newestPositionAt: rows[0]?.last_position_UTC || null,
    lastMessageAt: rows[0]?.last_position_UTC
      ? Date.parse(rows[0].last_position_UTC) || null
      : null,
    silentForMs: null,
    reconnectAttempt: 0,
    nextAttemptAt: null,
    staleAfterMs: sourceEntries.map((entry) => entry.staleAfterMs).filter((value) => Number.isFinite(value)).reduce((a, b) => Math.max(a, b), 0) || null,
    watchdog: 'multi-source',
  };
}
