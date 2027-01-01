// @ts-nocheck
/**
 * Open Waters AIS source helpers (AISStream-compatible WebSocket).
 *
 * Upstream: wss://ais.openwaters.io/v0/stream, APIKey in the subscription
 * frame, token from OPENWATERS_API_TOKEN. Open Waters is AISStream-compatible
 * in its frame shapes, so the existing AIS watchdog/adapter transport is
 * reused — but the source is labelled **Open Waters AIS**, never AISStream.
 *
 * Free personal plan limits (enforced by `aisSources.js`):
 *   - 2 streams, 50 messages/second
 *   - subscription area up to 400 square degrees (~20 by 20 degrees), or 50
 *     specific vessels
 *
 * Attribution: Open Waters AIS (https://openwaters.io/ais/), plus the credits
 * its upstream feeds require (Norway NLOD, Finland CC BY 4.0, volunteer data
 * CC0/ODbL). Free access is personal / non-commercial use only.
 *
 * @module openWatersAis
 */

export const OPEN_WATERS_STREAM_URL = 'wss://ais.openwaters.io/v0/stream';
export const OPEN_WATERS_DOCS_URL = 'https://openwaters.io/ais/';
export const OPEN_WATERS_TOKEN_ENV = 'OPENWATERS_API_TOKEN';

export const OPEN_WATERS_SOURCE_LABEL = 'Open Waters AIS';
export const OPEN_WATERS_ATTRIBUTION = 'Open Waters AIS (https://openwaters.io/ais/)';

/**
 * Required upstream credits carried by Open Waters feeds.
 * @type {string[]}
 */
export const OPEN_WATERS_SOURCE_CREDITS = Object.freeze([
  'Norway AIS: BarentsWatch / Norwegian Coastal Administration (NLOD)',
  'Finland AIS: Fintraffic Digitraffic (CC BY 4.0)',
  'Volunteer AIS data (CC0 / ODbL)',
]);

/**
 * Identifying User-Agent for the upstream WebSocket upgrade (app name,
 * version and a contact route). Open Waters' free plan asks clients to
 * identify themselves.
 */
export const AIS_PROXY_USER_AGENT = 'GodsEyeView/0.1 (ais-proxy; +https://github.com/Kytosyn/gods-eye-view-grok)';

/**
 * AIS message types subscribed by default (same set the vessel layer renders).
 * @type {string[]}
 */
export const AIS_DEFAULT_MESSAGE_TYPES = Object.freeze([
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
  'ShipStaticData',
  'StaticDataReport',
]);

/**
 * Non-commercial notice for docs / the PR. Open Waters limits free access to
 * personal, non-commercial use.
 */
export const OPEN_WATERS_LICENCE_NOTE =
  'Open Waters free access is for personal / non-commercial use only; commercial use needs an Open Waters plan.';

function cleanText(value, maxLength = 120) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : '';
}

function stringValue(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function numberValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizedHeading(value) {
  const heading = numberValue(value);
  return heading !== null && heading >= 0 && heading <= 360 ? heading : null;
}

/**
 * Normalize an AISStream-style UTC timestamp (Open Waters uses the same
 * `2027-01-01 02:29:38.534218145 +0000 UTC` shape) to ISO-8601.
 * @param {any} value
 * @param {number} [nowMs]
 * @returns {string}
 */
export function normalizeAisTimestamp(value, nowMs = Date.now()) {
  const text = stringValue(value);
  if (!text) return new Date(nowMs).toISOString();
  const normalized = text.replace(' +0000 UTC', 'Z').replace(' UTC', 'Z');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? new Date(nowMs).toISOString() : date.toISOString();
}

/** Parse an AIS timestamp into epoch seconds (fallback: now). */
export function aisEpochSeconds(value, nowMs = Date.now()) {
  const ms = Date.parse(normalizeAisTimestamp(value, nowMs));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : Math.floor(nowMs / 1000);
}

function vesselNameFromAis(metadata, message, staticData = {}) {
  return stringValue(
    metadata.ShipName
      ?? message.Name
      ?? message.ShipName
      ?? message.ReportA?.Name
      ?? staticData.name
  );
}

function vesselTypeFromAis(message, staticData = {}) {
  return stringValue(
    message.Type
      ?? message.ShipType
      ?? message.ReportB?.ShipType
      ?? staticData.type
  );
}

/**
 * Recognised AIS message types (the complete AISStream type set).
 * Kept here so the pure normalizer below can validate an envelope without
 * importing the transport adapter (adapter re-exports this set).
 * @type {Set<string>}
 */
export const AIS_RECOGNIZED_MESSAGE_TYPES = new Set([
  'AddressedSafetyMessage', 'AidsToNavigationReport', 'AssignedModeCommand',
  'BaseStationReport', 'BinaryAcknowledge', 'BinaryBroadcastMessage',
  'ChannelManagement', 'ClearToSendBroadcast', 'DataLinkManagementMessage',
  'DGNSSBroadcastBinaryMessage', 'ExtendedClassBPositionReport',
  'GNSSBroadcastBinaryMessage', 'GroupAssignmentCommand', 'Interrogation',
  'LongRangeAisBroadcastMessage', 'PositionReport', 'SafetyBroadcastMessage',
  'SafetyMessage', 'ShipStaticData', 'SingleSlotBinaryMessage',
  'StandardClassBPositionReport', 'StandardSAR_AircraftPositionReport',
  'StaticDataReport', 'UTCResponse', 'MultipleSlotBinaryMessage',
  'Acknowledge', 'CoordinatedUTCInquiry',
]);

/**
 * Normalize one AISStream-compatible envelope (Open Waters frame) into the
 * vessel row shape the client consumes.
 *
 * Returns `{ recognized: false }` for anything that is not a real AIS record
 * (the feed's liveness predicate), `{ recognized: true, row: null }` for a
 * positionless static record, and `{ recognized: true, row, staticData }` for
 * a position report. Pure: no clocks, no maps — the caller owns the caches.
 *
 * @param {Object} envelope Parsed envelope.
 * @param {{previousStatic?: Object|null, nowMs?: number}} [options]
 * @returns {{recognized: boolean, mmsi: string|null, row: Object|null, staticData: Object|null}}
 */
export function normalizeAisStreamEnvelope(envelope, { previousStatic = null, nowMs = Date.now() } = {}) {
  const none = { recognized: false, mmsi: null, row: null, staticData: null };
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return none;
  const messageType = envelope.MessageType;
  if (typeof messageType !== 'string' || !AIS_RECOGNIZED_MESSAGE_TYPES.has(messageType)) return none;
  const message = envelope.Message?.[messageType];
  if (!message || typeof message !== 'object') return none;

  const metadata = envelope.MetaData || envelope.Metadata || {};
  const mmsi = stringValue(metadata.MMSI ?? message.UserID ?? message.UserId ?? message.Mmsi);
  if (!mmsi) return none;

  let staticData = null;
  if (messageType === 'ShipStaticData' || messageType === 'StaticDataReport') {
    staticData = {
      name: vesselNameFromAis(metadata, message, previousStatic || {}),
      type: vesselTypeFromAis(message, previousStatic || {}),
      destination: cleanText(message.Destination),
      imo: stringValue(message.ImoNumber ?? message.IMO),
    };
  }

  const lat = numberValue(metadata.latitude ?? metadata.Latitude ?? message.Latitude);
  const lon = numberValue(metadata.longitude ?? metadata.Longitude ?? message.Longitude);
  // A positionless but well-formed record (static data) is still the feed
  // delivering AIS traffic, so it counts as liveness.
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { recognized: true, mmsi, row: null, staticData };
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return { recognized: true, mmsi, row: null, staticData };
  }

  const known = previousStatic || {};
  const timeValue = metadata.time_utc ?? metadata.TimeUtc;
  const row = {
    lat,
    lon,
    name: vesselNameFromAis(metadata, message, known) || `MMSI ${mmsi}`,
    mmsi,
    imo: stringValue(message.ImoNumber ?? message.IMO ?? known.imo),
    type: vesselTypeFromAis(message, known),
    destination: stringValue(message.Destination ?? known.destination),
    speed: numberValue(message.Sog ?? message.SOG),
    course: numberValue(message.Cog ?? message.COG),
    heading: normalizedHeading(message.TrueHeading ?? message.Heading),
    last_position_UTC: normalizeAisTimestamp(timeValue, nowMs),
    // Use the AIS message's own report time, not server ingest wall-clock —
    // trail spacing and dead reckoning depend on true fix epochs.
    last_position_epoch: aisEpochSeconds(timeValue, nowMs),
  };
  return { recognized: true, mmsi, row, staticData };
}
