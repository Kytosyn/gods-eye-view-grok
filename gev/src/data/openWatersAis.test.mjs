// @ts-nocheck
// Unit tests for the Open Waters AIS source helpers: identifying User-Agent,
// required credits, non-commercial note and the AISStream-compatible envelope
// normalizer (the Open Waters frames use the same shape as AISStream).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIS_DEFAULT_MESSAGE_TYPES,
  AIS_PROXY_USER_AGENT,
  OPEN_WATERS_ATTRIBUTION,
  OPEN_WATERS_DOCS_URL,
  OPEN_WATERS_LICENCE_NOTE,
  OPEN_WATERS_SOURCE_CREDITS,
  OPEN_WATERS_SOURCE_LABEL,
  OPEN_WATERS_STREAM_URL,
  OPEN_WATERS_TOKEN_ENV,
  normalizeAisStreamEnvelope,
} from './openWatersAis.js';

test('Open Waters constants name the right upstream and never AISStream', () => {
  assert.equal(OPEN_WATERS_STREAM_URL, 'wss://ais.openwaters.io/v0/stream');
  assert.equal(OPEN_WATERS_TOKEN_ENV, 'OPENWATERS_API_TOKEN');
  assert.equal(OPEN_WATERS_SOURCE_LABEL, 'Open Waters AIS');
  assert.equal(OPEN_WATERS_DOCS_URL, 'https://openwaters.io/ais/');
  assert.equal(OPEN_WATERS_ATTRIBUTION, 'Open Waters AIS (https://openwaters.io/ais/)');
  assert.doesNotMatch(`${OPEN_WATERS_SOURCE_LABEL} ${OPEN_WATERS_ATTRIBUTION} ${OPEN_WATERS_STREAM_URL}`, /aisstream/i);
});

test('the identifying User-Agent carries app name, version and a contact route', () => {
  assert.match(AIS_PROXY_USER_AGENT, /^GodsEyeView\/0\.1 \(ais-proxy; \+https:\/\/github\.com\/Kytosyn\/gods-eye-view-grok\)$/);
  assert.ok(AIS_PROXY_USER_AGENT.length < 120);
  assert.doesNotMatch(AIS_PROXY_USER_AGENT, /bilawalsidhu/i);
});

test('required upstream credits and the non-commercial limit are documented', () => {
  const credits = OPEN_WATERS_SOURCE_CREDITS.join(' | ');
  assert.match(credits, /Norway.*NLOD/i);
  assert.match(credits, /Finland.*CC BY 4\.0/i);
  assert.match(credits, /CC0/);
  assert.match(credits, /ODbL/);
  assert.match(OPEN_WATERS_LICENCE_NOTE, /non-commercial/i);
  assert.equal(AIS_DEFAULT_MESSAGE_TYPES.includes('PositionReport'), true);
  assert.equal(AIS_DEFAULT_MESSAGE_TYPES.includes('ShipStaticData'), true);
});

test('normalizeAisStreamEnvelope maps a PositionReport frame to the vessel row shape', () => {
  const envelope = {
    MessageType: 'PositionReport',
    Message: {
      PositionReport: {
        Cog: 104.1,
        Latitude: 1.3030166666666667,
        Longitude: 103.991,
        Sog: 12.3,
        TrueHeading: 512, // "not available" → null
        UserID: 525024097,
      },
    },
    MetaData: {
      MMSI: 525024097,
      ShipName: 'CAPITOL T2001',
      latitude: 1.3030166666666667,
      longitude: 103.991,
      time_utc: '2027-01-01 02:29:38.534218145 +0000 UTC',
    },
  };
  const result = normalizeAisStreamEnvelope(envelope, { nowMs: Date.parse('2027-01-01T02:30:00Z') });
  assert.equal(result.recognized, true);
  assert.equal(result.mmsi, '525024097');
  assert.equal(result.staticData, null);
  assert.equal(result.row.mmsi, '525024097');
  assert.equal(result.row.name, 'CAPITOL T2001');
  assert.equal(result.row.lat, 1.3030166666666667);
  assert.equal(result.row.lon, 103.991);
  assert.equal(result.row.speed, 12.3);
  assert.equal(result.row.course, 104.1);
  assert.equal(result.row.heading, null);
  assert.equal(result.row.last_position_UTC, '2027-01-01T02:29:38.534Z');
  assert.equal(result.row.last_position_epoch, Math.floor(Date.parse('2027-01-01T02:29:38.534Z') / 1000));
  // The row carries only map-display fields (no raw message body, no MetaData).
  assert.deepEqual(Object.keys(result.row).sort(), [
    'course', 'destination', 'heading', 'imo', 'last_position_UTC', 'last_position_epoch',
    'lat', 'lon', 'mmsi', 'name', 'speed', 'type',
  ]);
});

test('normalizeAisStreamEnvelope carries ship static data and merges it into later rows', () => {
  const staticEnvelope = {
    MessageType: 'ShipStaticData',
    Message: {
      ShipStaticData: {
        UserID: 525024097,
        Name: 'CAPITOL T2001',
        Type: 80,
        ImoNumber: 9612345,
        Destination: 'SINGAPORE',
      },
    },
    MetaData: { MMSI: 525024097, latitude: 1.3, longitude: 103.99 },
  };
  const first = normalizeAisStreamEnvelope(staticEnvelope);
  assert.equal(first.recognized, true);
  assert.equal(first.staticData.name, 'CAPITOL T2001');
  assert.equal(first.staticData.type, '80');
  assert.equal(first.staticData.destination, 'SINGAPORE');
  assert.equal(first.staticData.imo, '9612345');
  // Static data that carries a position still yields a row with the static fields.
  assert.equal(first.row.name, 'CAPITOL T2001');
  assert.equal(first.row.type, '80');

  // A positionless static frame is liveness only (recognized, no row).
  const positionless = normalizeAisStreamEnvelope({
    MessageType: 'ShipStaticData',
    Message: { ShipStaticData: { UserID: 525024098, Name: 'NO FIX VESSEL', Type: 70 } },
    MetaData: { MMSI: 525024098 },
  });
  assert.equal(positionless.recognized, true);
  assert.equal(positionless.row, null);
  assert.equal(positionless.staticData.name, 'NO FIX VESSEL');

  const positionAfter = normalizeAisStreamEnvelope({
    MessageType: 'PositionReport',
    Message: { PositionReport: { Sog: 0, Cog: 360, Latitude: 1.31, Longitude: 103.99, UserID: 525024097 } },
    MetaData: { MMSI: 525024097, latitude: 1.31, longitude: 103.99 },
  }, { previousStatic: first.staticData });
  assert.equal(positionAfter.row.name, 'CAPITOL T2001');
  assert.equal(positionAfter.row.type, '80');
  assert.equal(positionAfter.row.destination, 'SINGAPORE');
  assert.equal(positionAfter.row.imo, '9612345');
  assert.equal(positionAfter.row.course, 360);
});

test('normalizeAisStreamEnvelope rejects non-AIS, malformed and out-of-range input', () => {
  assert.equal(normalizeAisStreamEnvelope(null).recognized, false);
  assert.equal(normalizeAisStreamEnvelope({}).recognized, false);
  assert.equal(normalizeAisStreamEnvelope({ MessageType: 'NotAType', Message: {} }).recognized, false);
  // A body without an MMSI proves nothing about the feed.
  assert.equal(normalizeAisStreamEnvelope({ MessageType: 'PositionReport', Message: { PositionReport: { Latitude: 1, Longitude: 2 } } }).recognized, false);
  // Telegram-style junk.
  assert.equal(normalizeAisStreamEnvelope({ Message: { CompressionEnabled: true }, MessageType: 'SubscriptionConfirmation' }).recognized, false);
  // Valid record with an impossible coordinate is liveness, not a row.
  const bad = normalizeAisStreamEnvelope({
    MessageType: 'PositionReport',
    Message: { PositionReport: { Latitude: 95, Longitude: 200, UserID: 123456789 } },
    MetaData: { MMSI: 123456789 },
  });
  assert.equal(bad.recognized, true);
  assert.equal(bad.row, null);
});
