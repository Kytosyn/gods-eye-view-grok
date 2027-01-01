// @ts-nocheck
/**
 * Honest coverage boundary for the keyless public AIS feed.
 *
 * The keyless deployment serves Fintraffic Digitraffic open AIS, which only
 * covers the Baltic Sea (`DIGITRAFFIC_COVERAGE` in `digitrafficAis.js`).
 * `/api/ais-live` carries that `coverage` object (region, keyless, note) on
 * every keyless payload; the vessel layer and the layer panel must state the
 * limit wherever the feed is the keyless one, and must not leave an empty
 * vessel layer silently reading as "no ships anywhere".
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
export const KEYLESS_AIS_COVERAGE_NOTE = 'Baltic Sea only · global AIS needs AISSTREAM_API_KEY';

/** Finite numeric coordinate or null (rejects null/undefined/''/NaN). */
function finiteCoordinate(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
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
export function vesselCoverageNotice({ coverage, camera = null, count = 0, extent } = {}) {
  const bounds = extent || VESSEL_COVERAGE_EXTENT;
  const region = keylessCoverageRegion(coverage, bounds);
  if (!region) return null;
  const normalized = normalizeAisCoverage(coverage);
  const inExtent = classifyCoverageView(camera, bounds);
  const short = region === bounds.region
    ? KEYLESS_AIS_COVERAGE_NOTE
    : `${region} only · global AIS needs AISSTREAM_API_KEY`;
  const vesselCount = Number.isFinite(Number(count)) ? Number(count) : 0;
  const outOfCoverage = inExtent === 'outside' && vesselCount === 0;
  const text = outOfCoverage
    ? `No vessels in this view — keyless public AIS covers the ${region} only. Set AISSTREAM_API_KEY for global AIS coverage.`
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
