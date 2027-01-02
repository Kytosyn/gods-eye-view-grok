// @ts-nocheck
/**
 * Keyless public AIS source — Fintraffic Digitraffic open AIS (Baltic Sea).
 *
 * Always served by /api/ais-live — alone when no keyed source is configured,
 * alongside Open Waters AIS (and Pelyr when enabled) otherwise — so the vessel
 * and tanker layer is never dark on a keyless public deployment. Coverage is
 * the Finnish AIS network (Baltic Sea: Gulf of Finland, Gulf of Bothnia, Turku
 * and Åland archipelagos) — the UI must say so honestly.
 *
 * Sources (keyless, no sign-up):
 *   - Locations: https://meri.digitraffic.fi/api/ais/v1/locations  (GeoJSON FeatureCollection)
 *   - Vessel metadata: https://meri.digitraffic.fi/api/ais/v1/vessels
 *   Licence: Fintraffic / Digitraffic open data, CC BY 4.0.
 *   NOTE: the API answers 406 unless the request carries `Accept-Encoding: gzip`.
 *
 * Pure normalizers here so they can be unit-tested without a network; the
 * Vite proxy performs the fetches and caching.
 *
 * @module digitrafficAis
 */

import { OUTBOUND_USER_AGENT } from './outboundIdentity.js';

export const DIGITRAFFIC_LOCATIONS_URL = 'https://meri.digitraffic.fi/api/ais/v1/locations';
export const DIGITRAFFIC_VESSELS_URL = 'https://meri.digitraffic.fi/api/ais/v1/vessels';
// Single outbound identity (outboundIdentity.js): Kytosyn repo UA, no duplicate literal.
export const DIGITRAFFIC_USER_AGENT = OUTBOUND_USER_AGENT;
export const DIGITRAFFIC_SOURCE_LABEL = 'Digitraffic Open AIS (Baltic Sea)';
export const DIGITRAFFIC_ATTRIBUTION = 'Fintraffic Digitraffic open AIS data (CC BY 4.0)';
export const DIGITRAFFIC_COVERAGE = Object.freeze({
  region: 'Baltic Sea',
  keyless: true,
  note: 'Keyless public AIS (Fintraffic Digitraffic) covers the Baltic Sea. Set OPENWATERS_API_TOKEN for Open Waters AIS coverage.',
});

function cleanText(value, maxLength = 120) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : '';
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * AIS true heading: 0..359 valid, 360..511 ("not available") invalid → null so
 * the client falls back to COG.
 * @param {any} value Raw heading value.
 * @returns {number|null}
 */
export function normalizeAisHeading(value) {
  const number = finiteOrNull(value);
  if (number === null) return null;
  return number >= 0 && number < 360 ? number : null;
}

/**
 * COG: 0..360 valid (360 normalises to 0), other values → null.
 * @param {any} value Raw course-over-ground value.
 * @returns {number|null}
 */
export function normalizeAisCourse(value) {
  const number = finiteOrNull(value);
  if (number === null) return null;
  if (number < 0 || number > 360) return null;
  return number === 360 ? 0 : number;
}

/**
 * Index Digitraffic vessel metadata (`/api/ais/v1/vessels`) by MMSI string.
 * @param {any} vesselsMeta Raw parsed JSON array.
 * @returns {Map<string, Object>}
 */
export function indexDigitrafficMetadata(vesselsMeta) {
  const byMmsi = new Map();
  for (const vessel of Array.isArray(vesselsMeta) ? vesselsMeta : []) {
    const mmsi = vessel?.mmsi != null ? String(vessel.mmsi).trim() : '';
    if (mmsi) byMmsi.set(mmsi, vessel);
  }
  return byMmsi;
}

/**
 * Normalize a Digitraffic locations GeoJSON payload + vessel metadata into the
 * same row shape the /api/ais-live proxy emits, so the client's vessel
 * normalizer (`aisLiveVessels.js`) consumes it unchanged.
 *
 * `shipType` is the numeric AIS ship type; the client maps 80-89 → TANKER
 * (vesselLabels.normalizeVesselType), 70-79 → CARGO, etc.
 *
 * @param {any} locationsPayload Parsed GeoJSON FeatureCollection.
 * @param {any} vesselsMeta Parsed `/api/ais/v1/vessels` array (or a Map from indexDigitrafficMetadata).
 * @param {{maxRows?: number, nowMs?: number}} [options]
 * @returns {Array<Object>}
 */
export function normalizeDigitrafficAis(locationsPayload, vesselsMeta, { maxRows = 4000 } = {}) {
  const metaByMmsi = vesselsMeta instanceof Map ? vesselsMeta : indexDigitrafficMetadata(vesselsMeta);
  const features = Array.isArray(locationsPayload?.features) ? locationsPayload.features : [];
  const rows = [];
  for (const feature of features) {
    const coords = feature?.geometry?.coordinates;
    const props = feature?.properties || {};
    const mmsi = String(feature?.mmsi ?? props.mmsi ?? '').trim();
    const lat = Number(coords?.[1]);
    const lon = Number(coords?.[0]);
    if (!mmsi || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const meta = metaByMmsi.get(mmsi) || {};
    const tsMs = Number(props.timestampExternal);
    const ts = Number.isFinite(tsMs) && tsMs > 0 ? new Date(tsMs) : null;
    const iso = ts && !Number.isNaN(ts.getTime()) ? ts.toISOString() : null;
    rows.push({
      mmsi,
      lat,
      lon,
      name: cleanText(meta.name) || `MMSI ${mmsi}`,
      imo: meta.imo && Number(meta.imo) > 0 ? String(meta.imo) : '',
      type: meta.shipType != null ? String(meta.shipType) : '',
      destination: cleanText(meta.destination),
      speed: finiteOrNull(props.sog),
      course: normalizeAisCourse(props.cog),
      heading: normalizeAisHeading(props.heading),
      last_position_UTC: iso,
      last_position_epoch: iso ? Math.floor(ts.getTime() / 1000) : null,
    });
    if (rows.length >= maxRows) break;
  }
  rows.sort((a, b) => (b.last_position_epoch || 0) - (a.last_position_epoch || 0));
  return rows;
}

/**
 * True when a Digitraffic row is an AIS tanker (ship type 80-89).
 * @param {Object} row Normalized row.
 * @returns {boolean}
 */
export function isTankerRow(row) {
  const code = Number(row?.type);
  return Number.isFinite(code) && Math.floor(code / 10) === 8;
}
