// @ts-nocheck
/**
 * Honest coverage notices for the live AIS vessel layer.
 *
 * Two shapes reach `vesselCoverageNotice`:
 *
 *  - Keyless deployment: `/api/ais-live` serves Fintraffic Digitraffic open AIS
 *    alone, which only covers the Baltic Sea (`DIGITRAFFIC_COVERAGE`). The
 *    payload carries `coverage` (region, keyless, note) and the layer/panel
 *    must state the limit so an empty view never reads as "no ships anywhere".
 *  - Multi-source deployment: the payload carries `sources[]` (Open Waters AIS
 *    for the viewer's region, Digitraffic for the Baltic Sea, optional Pelyr);
 *    the notice lists which regions each active source covers.
 *
 * Pure module (no Cesium, no DOM) so the bounds and the message rules can be
 * unit-tested without a viewer.
 *
 * @module vesselCoverage
 */

/**
 * Geographic extent the keyless Digitraffic AIS feed covers: the Baltic Sea
 * proper plus the Gulf of Bothnia, Gulf of Finland and the Finnish archipelagos.
 * Longitudes are east-positive degrees, latitudes north-positive degrees.
 * @type {{region: string, minLat: number, maxLat: number, minLon: number, maxLon: number}}
 */
export const VESSEL_COVERAGE_EXTENT = Object.freeze({
  region: 'Baltic Sea',
  minLat: 53,
  maxLat: 66,
  minLon: 9,
  maxLon: 31,
});

/** Short, always-visible coverage note for the keyless feed. */
export const KEYLESS_AIS_COVERAGE_NOTE = 'Baltic Sea only · Open Waters AIS needs OPENWATERS_API_TOKEN';

/** Finite numeric coordinate or null (rejects null/undefined/''/NaN). */
function finiteCoordinate(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalize the multi-source `/api/ais-live` `sources[]` array into plain
 * display records (strings/numbers only, so nothing can stringify to
 * `[object Object]` in the layer panel).
 * @param {any} sources Raw payload sources.
 * @returns {Array<{id: string, label: string, status: string, coverage: string,
 *   attribution: string, region: {south: number, west: number, north: number, east: number}|null,
 *   rowCount: number}>}
 */
export function normalizeAisSources(sources) {
  if (!Array.isArray(sources)) return [];
  const out = [];
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    const id = typeof source.id === 'string' ? source.id.trim().slice(0, 32) : '';
    const label = typeof source.label === 'string' ? source.label.trim().slice(0, 80) : '';
    if (!id || !label) continue;
    const status = typeof source.status === 'string' ? source.status.trim().slice(0, 24) : '';
    const coverage = typeof source.coverage === 'string' ? source.coverage.trim().slice(0, 160) : '';
    const attribution = typeof source.attribution === 'string' ? source.attribution.trim().slice(0, 300) : '';
    const region = source.region && typeof source.region === 'object'
      && [source.region.south, source.region.west, source.region.north, source.region.east].every((value) => Number.isFinite(Number(value)))
      ? {
        south: Number(source.region.south),
        west: Number(source.region.west),
        north: Number(source.region.north),
        east: Number(source.region.east),
      }
      : null;
    out.push({
      id,
      label,
      status,
      coverage,
      attribution,
      region,
      rowCount: Number.isFinite(Number(source.rowCount)) ? Number(source.rowCount) : 0,
    });
  }
  return out;
}

/**
 * Human list of which regions the live AIS sources cover and each source's
 * real status, e.g. `Open Waters AIS — Singapore (1.00–1.60°N,
 * 103.50–104.30°E) · live; Digitraffic Open AIS (Baltic Sea) · live`. Sources
 * that are disabled / unconfigured / have no coverage text are left out; a
 * non-live source carries its status so the panel never implies it contributes.
 * @param {ReturnType<typeof normalizeAisSources>} sources
 * @returns {string}
 */
export function aisSourceRegionSummary(sources) {
  const parts = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source?.coverage) continue;
    if (['disabled', 'missing-key', 'missing-token'].includes(source.status)) continue;
    const label = String(source.label || source.id || '').trim();
    if (!label) continue;
    const coverage = String(source.coverage).trim();
    const redundant = coverage && label.toLowerCase().includes(coverage.toLowerCase());
    let text = !coverage || redundant ? label : `${label} — ${coverage}`;
    const status = String(source.status || '').trim();
    if (status) text += ` · ${status}`;
    parts.push(text);
  }
  return parts.join('; ');
}

/**
 * Normalize the `/api/ais-live` `coverage` field into a small plain object, or
 * null when absent/unusable. Keeps only plain string/boolean fields so a
 * stray object can never reach `getStats()` and stringify to `[object Object]`.
 * @param {any} coverage Raw payload coverage.
 * @returns {{region: string|null, keyless: boolean, note: string|null}|null}
 */
export function normalizeAisCoverage(coverage) {
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) return null;
  const region = typeof coverage.region === 'string' && coverage.region.trim()
    ? coverage.region.trim().slice(0, 80)
    : null;
  const note = typeof coverage.note === 'string' && coverage.note.trim()
    ? coverage.note.trim().slice(0, 240)
    : null;
  const keyless = coverage.keyless === true;
  if (!region && !note && !keyless) return null;
  return { region, keyless, note };
}

/**
 * Region label of an active keyless coverage object, or null when the payload
 * does not describe a keyless feed (the keyed AISStream path has no coverage
 * boundary and stays unchanged).
 * @param {any} coverage Raw or normalized coverage.
 * @param {{region: string}} [extent=VESSEL_COVERAGE_EXTENT]
 * @returns {string|null}
 */
export function keylessCoverageRegion(coverage, extent = VESSEL_COVERAGE_EXTENT) {
  const normalized = normalizeAisCoverage(coverage);
  if (!normalized || !normalized.keyless) return null;
  return normalized.region || extent.region;
}

/**
 * Classify the camera's geographic position against the keyless coverage
 * extent. `camera` is `{ lat, lon }` in degrees (a Cesium Cartographic must be
 * converted to degrees by the caller). Unknown/degenerate views return
 * `'unknown'` so the UI never claims "outside coverage" for a view it cannot
 * place.
 * @param {any} camera `{ lat, lon }` in degrees, or null/undefined.
 * @param {{minLat: number, maxLat: number, minLon: number, maxLon: number}} [extent]
 * @returns {'inside'|'outside'|'unknown'}
 */
export function classifyCoverageView(camera, extent = VESSEL_COVERAGE_EXTENT) {
  if (!camera || typeof camera !== 'object') return 'unknown';
  const lat = finiteCoordinate(camera.lat);
  const lon = finiteCoordinate(camera.lon);
  if (lat === null || lon === null) return 'unknown';
  if (lat < -90 || lat > 90) return 'unknown';
  let normalizedLon = lon;
  while (normalizedLon > 180) normalizedLon -= 360;
  while (normalizedLon < -180) normalizedLon += 360;
  const inside = lat >= extent.minLat
    && lat <= extent.maxLat
    && normalizedLon >= extent.minLon
    && normalizedLon <= extent.maxLon;
  return inside ? 'inside' : 'outside';
}

/**
 * Coverage message for the vessel layer under the current keyless feed and
 * view, or null when the active feed is not keyless.
 *
 * - `short`: the standing note shown whenever the keyless feed is active
 *   ("Baltic Sea only · global AIS needs AISSTREAM_API_KEY").
 * - `text`: what the layer panel should show for this view. When the layer is
 *   enabled with 0 vessels and the camera is outside the coverage extent, this
 *   is the explicit "no vessels in this view — keyless AIS covers the Baltic
 *   Sea only" notice instead of a bare zero count; otherwise it is `short`.
 *
 * @param {{coverage?: any, camera?: {lat?: number, lon?: number}|null, count?: number,
 *   extent?: {region?: string, minLat: number, maxLat: number, minLon: number, maxLon: number}}}
 *   [input]
 * @returns {{region: string, inExtent: 'inside'|'outside'|'unknown',
 *   outOfCoverage: boolean, short: string, text: string, note: string|null}|null}
 */
export function vesselCoverageNotice({ coverage, camera = null, count = 0, extent, sources } = {}) {
  const normalizedSources = normalizeAisSources(sources);
  if (normalizedSources.length) {
    const summary = aisSourceRegionSummary(normalizedSources);
    if (!summary) return null;
    const vesselCount = Number.isFinite(Number(count)) ? Number(count) : 0;
    const outOfCoverage = vesselCount === 0;
    return {
      region: 'Multiple regions',
      inExtent: 'unknown',
      outOfCoverage,
      short: summary,
      text: outOfCoverage
        ? `No vessels in this view — live AIS sources cover: ${summary}`
        : summary,
      note: null,
    };
  }
  const bounds = extent || VESSEL_COVERAGE_EXTENT;
  const region = keylessCoverageRegion(coverage, bounds);
  if (!region) return null;
  const normalized = normalizeAisCoverage(coverage);
  const inExtent = classifyCoverageView(camera, bounds);
  const short = region === bounds.region
    ? KEYLESS_AIS_COVERAGE_NOTE
    : `${region} only · Open Waters AIS needs OPENWATERS_API_TOKEN`;
  const vesselCount = Number.isFinite(Number(count)) ? Number(count) : 0;
  const outOfCoverage = inExtent === 'outside' && vesselCount === 0;
  const text = outOfCoverage
    ? `No vessels in this view — keyless public AIS covers the ${region} only. Set OPENWATERS_API_TOKEN for Open Waters AIS coverage.`
    : short;
  return {
    region,
    inExtent,
    outOfCoverage,
    short,
    text,
    note: normalized?.note || null,
  };
}

/**
 * Cesium `Rectangle.fromDegrees` corner order for the coverage outline:
 * [westLon, southLat, eastLon, northLat].
 * @param {{minLat: number, maxLat: number, minLon: number, maxLon: number}} [extent]
 * @returns {number[]}
 */
export function coverageExtentDegrees(extent = VESSEL_COVERAGE_EXTENT) {
  return [extent.minLon, extent.minLat, extent.maxLon, extent.maxLat];
}
