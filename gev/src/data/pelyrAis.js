// @ts-nocheck
/**
 * Pelyr OPEN-AIS source helpers (HTTPS API + WebSocket stream).
 *
 * Docs: https://dashboard.pelyr.com/en/docs/stream and
 *       https://dashboard.pelyr.com/en/docs/api
 *
 * Free non-commercial plan limits (enforced in `aisSources.js`):
 *   - 2 streams, 10 bounding boxes totalling 3.5 million km²
 *   - 2 REST requests/minute, 1,000 vessels per REST response
 *
 * Licence: Pelyr Data Licence 2.0. The credit
 * "AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0" is required for
 * non-commercial use, plus the credits of the third-party feeds Pelyr relays
 * (`sources[]` in the stream `welcome` frame / `GET /v1/sources`).
 *
 * Pelyr forbids passing on raw data as a file, feed or API, relaying the
 * service and bulk extraction. This module therefore maps ONLY the minimal
 * map-display fields (mmsi, lat, lon, sog, cog, heading, name/static) — never
 * raw NMEA, never the full message body — and the proxy serves only the
 * current viewer region (≤3.5M km², one box) with a one-minute cache.
 *
 * Because `/api/ais-live` is a public JSON endpoint that returns vessel
 * positions to the browser, Pelyr stays DISABLED unless the operator opts in
 * with PELYR_ENABLED=1 (and PELYR_API_KEY is set) until Pelyr confirms the
 * use. See the PR for the licensing risk note.
 *
 * @module pelyrAis
 */

import { clampRegionKm2, OPEN_WATERS_DEFAULT_REGION } from './aisSources.js';
import { AIS_PROXY_USER_AGENT } from './openWatersAis.js';

export const PELYR_STREAM_URL = 'wss://stream.pelyr.com/v1/stream';
export const PELYR_API_BASE = 'https://api.pelyr.com';
export const PELYR_VESSELS_URL = 'https://api.pelyr.com/v1/vessels';
export const PELYR_SOURCES_URL = 'https://api.pelyr.com/v1/sources';
export const PELYR_DOCS_URL = 'https://dashboard.pelyr.com/en/docs/stream';

export const PELYR_TOKEN_ENV = 'PELYR_API_KEY';
/** Explicit opt-in flag: Pelyr stays dark unless this is `1`. */
export const PELYR_ENABLED_ENV = 'PELYR_ENABLED';

export const PELYR_SOURCE_LABEL = 'Pelyr AIS';
export const PELYR_CREDIT = 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0';
export const PELYR_LICENCE_URL = 'https://pelyr.com/pelyr-data-license';
export const PELYR_ATTRIBUTION = `${PELYR_CREDIT} (${PELYR_LICENCE_URL})`;

/**
 * Third-party source credits Pelyr requires alongside its own credit
 * (resolved from `sources[]` on the live connection / `GET /v1/sources`).
 * @type {string[]}
 */
export const PELYR_REQUIRED_SOURCE_CREDITS = Object.freeze([
  'Fintraffic / digitraffic.fi — CC BY 4.0',
  'BarentsWatch — NLOD',
  'Other Pelyr sources — per Pelyr /v1/sources (CC0 / ODbL where stated)',
]);

export const PELYR_ATTRIBUTION_FULL =
  `${PELYR_ATTRIBUTION}; source credits: ${PELYR_REQUIRED_SOURCE_CREDITS.join('; ')}`;

/** Free plan: 1,000 vessels per REST response. */
export const PELYR_DEFAULT_REGION = Object.freeze({ ...OPEN_WATERS_DEFAULT_REGION });

/** Message types the Pelyr stream subscription asks for (vessel positions). */
export const PELYR_MESSAGE_TYPES = Object.freeze([1, 2, 3, 18, 19]);
/** `fields: "position"` returns the minimal 8-field position frame. */
export const PELYR_SUBSCRIBE_FIELDS = 'position';

/**
 * Pelyr is active only when the operator explicitly enabled it AND a key is
 * present. Absent key → skip Pelyr cleanly (no request, no error).
 * @param {Object} [env=process.env]
 * @returns {{enabled: boolean, hasKey: boolean, optedIn: boolean}}
 */
export function pelyrStatus(env = process.env) {
  const optedIn = String(env?.[PELYR_ENABLED_ENV] || '').trim() === '1';
  const hasKey = Boolean(String(env?.[PELYR_TOKEN_ENV] || '').trim());
  return { enabled: optedIn && hasKey, hasKey, optedIn };
}

/**
 * Request headers for Pelyr REST calls. The key travels in the Authorization
 * header only (a key in the query string is rejected with `400 key_in_query`).
 * @param {string} token
 * @returns {Record<string, string>}
 */
export function pelyrRestHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'User-Agent': AIS_PROXY_USER_AGENT,
  };
}

/**
 * Build a `GET /v1/vessels` URL for a bounded region (west,south,east,north).
 * The box is clamped to the Free plan's 3.5M km² and `max` to 1,000.
 * @param {{south: number, west: number, north: number, east: number}} region
 * @param {{max?: number}} [options]
 * @returns {{url: string, region: Object}}
 */
export function pelyrVesselsRequest(region, { max = 1000 } = {}) {
  const bounded = clampRegionKm2(region);
  const limit = Math.max(1, Math.min(1000, Math.round(Number(max) || 1000)));
  const bbox = [bounded.west, bounded.south, bounded.east, bounded.north].join(',');
  return {
    url: `${PELYR_VESSELS_URL}?bbox=${encodeURIComponent(bbox)}&max=${limit}`,
    region: bounded,
  };
}

/**
 * Pelyr WebSocket `subscribe` frame for the current map region (one box,
 * clamped to the plan area limit, minimal `position` fields only).
 * @param {{south: number, west: number, north: number, east: number}} region
 * @param {{id?: string}} [options]
 * @returns {{type: 'subscribe', id: string, bbox: Array<{west: number, south: number, east: number, north: number}>, fields: string, msg_types: number[]}}
 */
export function buildPelyrSubscribeFrame(region, { id = 'gev-map' } = {}) {
  const bounded = clampRegionKm2(region);
  return {
    type: 'subscribe',
    id,
    bbox: [{ west: bounded.west, south: bounded.south, east: bounded.east, north: bounded.north }],
    fields: PELYR_SUBSCRIBE_FIELDS,
    msg_types: [...PELYR_MESSAGE_TYPES],
  };
}

function cleanText(value, maxLength = 120) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : '';
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeCourse(value) {
  const number = finiteOrNull(value);
  if (number === null || number < 0 || number > 360) return null;
  return number === 360 ? 0 : number;
}

function normalizeHeading(value) {
  const number = finiteOrNull(value);
  return number !== null && number >= 0 && number < 360 ? number : null;
}

/** Pelyr ISO timestamps into epoch seconds + ISO (null when unparseable). */
function parsePelyrTs(value) {
  const text = String(value ?? '').trim();
  if (!text) return { iso: null, epoch: null };
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return { iso: null, epoch: null };
  return { iso: new Date(ms).toISOString(), epoch: Math.floor(ms / 1000) };
}

/** Map one Pelyr position object to a minimal map-display vessel row. */
function positionToRow(mmsi, position, staticData) {
  const lat = finiteOrNull(position?.lat);
  const lon = finiteOrNull(position?.lon);
  if (!mmsi || lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const ts = parsePelyrTs(position?.ts);
  const name = cleanText(staticData?.name) || `MMSI ${mmsi}`;
  const imo = staticData?.imo && Number(staticData.imo) > 0 ? String(staticData.imo) : '';
  const type = staticData?.type !== null && staticData?.type !== undefined ? String(staticData.type) : '';
  const destination = cleanText(staticData?.dest);
  return {
    mmsi: String(mmsi),
    lat,
    lon,
    name,
    imo,
    type,
    destination,
    speed: finiteOrNull(position?.sog),
    course: normalizeCourse(position?.cog),
    heading: normalizeHeading(position?.heading),
    last_position_UTC: ts.iso,
    last_position_epoch: ts.epoch,
  };
}

/**
 * Normalize a `GET /v1/vessels` response into minimal vessel rows.
 *
 * Only map-display fields are kept: the raw Pelyr record (licence ids, flags,
 * plausibility, h3, etc.) is never relayed. Capped at `maxRows` (≤1,000).
 *
 * @param {any} payload Parsed JSON response.
 * @param {{maxRows?: number, nowMs?: number}} [options]
 * @returns {{rows: Array<Object>, count: number, truncated: boolean, generatedAt: string|null}}
 */
export function normalizePelyrVesselsResponse(payload, { maxRows = 1000 } = {}) {
  const limit = Math.max(1, Math.min(1000, Math.round(Number(maxRows) || 1000)));
  const vessels = Array.isArray(payload?.vessels) ? payload.vessels : [];
  const rows = [];
  const seen = new Set();
  for (const vessel of vessels) {
    if (rows.length >= limit) break;
    const mmsi = vessel?.mmsi !== null && vessel?.mmsi !== undefined ? String(vessel.mmsi).trim() : '';
    if (!mmsi || seen.has(mmsi)) continue;
    const row = positionToRow(mmsi, vessel.position, vessel.static || {});
    if (!row) continue;
    seen.add(mmsi);
    rows.push(row);
  }
  rows.sort((a, b) => (b.last_position_epoch || 0) - (a.last_position_epoch || 0));
  return {
    rows,
    count: rows.length,
    truncated: payload?.truncated === true,
    generatedAt: typeof payload?.generated_at === 'string' ? payload.generated_at : null,
  };
}

/**
 * Normalize one Pelyr stream `position` frame (`fields: "position"` → 8
 * fields: mmsi, msg_type, lat, lon, sog, cog, heading, rx_ts). Only those
 * fields are used; anything else on the frame is ignored and never relayed.
 * @param {any} frame Parsed stream frame.
 * @param {{nowMs?: number}} [options]
 * @returns {Object|null} Minimal vessel row, or null.
 */
export function normalizePelyrPositionFrame(frame) {
  if (!frame || typeof frame !== 'object' || frame.type !== 'position') return null;
  const data = frame.data || {};
  const msgType = Number(data.msg_type);
  if (Number.isFinite(msgType) && ![1, 2, 3, 18, 19].includes(msgType)) return null;
  const mmsi = data.mmsi !== null && data.mmsi !== undefined ? String(data.mmsi).trim() : '';
  const row = positionToRow(mmsi, {
    lat: data.lat,
    lon: data.lon,
    sog: data.sog,
    cog: data.cog,
    heading: data.heading,
    ts: data.rx_ts,
  }, {});
  return row;
}

/**
 * Extract attribution lines from a Pelyr `welcome` frame's `sources[]`.
 * Entries with an empty attribution (the reserved id "0" entry) are skipped.
 * @param {any} welcomeFrame
 * @returns {string[]}
 */
export function pelyrWelcomeAttributions(welcomeFrame) {
  const sources = Array.isArray(welcomeFrame?.sources) ? welcomeFrame.sources : [];
  const lines = [];
  for (const source of sources) {
    const text = typeof source?.attribution === 'string' ? source.attribution.trim() : '';
    const licence = typeof source?.license === 'string' ? source.license.trim() : '';
    if (text) lines.push(text);
    else if (licence && licence !== 'NOASSERTION') lines.push(licence);
  }
  return [...new Set(lines)];
}
