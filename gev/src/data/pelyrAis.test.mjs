// @ts-nocheck
// Unit tests for the Pelyr AIS source helpers: opt-in gating, licence credit,
// request builders within the Free plan limits and the minimal map-display
// normalizers (only mmsi/lat/lon/sog/cog/heading + static name are kept).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PELYR_API_BASE,
  PELYR_CREDIT,
  PELYR_DEFAULT_REGION,
  PELYR_ENABLED_ENV,
  PELYR_LICENCE_URL,
  PELYR_SOURCE_LABEL,
  PELYR_STREAM_URL,
  PELYR_TOKEN_ENV,
  buildPelyrSubscribeFrame,
  normalizePelyrPositionFrame,
  normalizePelyrVesselsResponse,
  pelyrRestHeaders,
  pelyrStatus,
  pelyrVesselsRequest,
  pelyrWelcomeAttributions,
} from './pelyrAis.js';
import { PELYR_MAX_AREA_KM2, regionAreaKm2 } from './aisSources.js';

test('Pelyr constants name the upstream and the exact required credit', () => {
  assert.equal(PELYR_STREAM_URL, 'wss://stream.pelyr.com/v1/stream');
  assert.equal(PELYR_API_BASE, 'https://api.pelyr.com');
  assert.equal(PELYR_TOKEN_ENV, 'PELYR_API_KEY');
  assert.equal(PELYR_ENABLED_ENV, 'PELYR_ENABLED');
  assert.equal(PELYR_SOURCE_LABEL, 'Pelyr AIS');
  assert.equal(PELYR_CREDIT, 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0');
  assert.equal(PELYR_LICENCE_URL, 'https://pelyr.com/pelyr-data-license');
  assert.equal(PELYR_MAX_AREA_KM2, 3_500_000);
});

test('Pelyr is skipped cleanly without a key and disabled unless explicitly opted in', () => {
  assert.deepEqual(pelyrStatus({}), { enabled: false, hasKey: false, optedIn: false });
  assert.deepEqual(pelyrStatus({ PELYR_API_KEY: 'unit-test-key' }), { enabled: false, hasKey: true, optedIn: false });
  assert.deepEqual(pelyrStatus({ PELYR_ENABLED: '1' }), { enabled: false, hasKey: false, optedIn: true });
  assert.deepEqual(pelyrStatus({ PELYR_ENABLED: 'true', PELYR_API_KEY: 'unit-test-key' }), { enabled: false, hasKey: true, optedIn: false });
  assert.deepEqual(pelyrStatus({ PELYR_ENABLED: '1', PELYR_API_KEY: 'unit-test-key' }), { enabled: true, hasKey: true, optedIn: true });
  assert.deepEqual(pelyrStatus({ [PELYR_ENABLED_ENV]: '1', [PELYR_TOKEN_ENV]: '  ' }), { enabled: false, hasKey: false, optedIn: true });
});

test('pelyrRestHeaders sends the key as a bearer header only', () => {
  const headers = pelyrRestHeaders('unit-test-key');
  assert.equal(headers.Authorization, 'Bearer unit-test-key');
  assert.equal(headers.Accept, 'application/json');
  assert.match(headers['User-Agent'], /^GodsEyeView\/0\.1 \(ais-proxy; \+https:\/\/github\.com\/Kytosyn\/gods-eye-view-grok\)$/);
});

test('pelyrVesselsRequest clamps the bbox to 3.5M km² and max to 1,000', () => {
  const huge = { label: 'Huge', south: -60, west: -120, north: 60, east: 120 };
  const { url, region } = pelyrVesselsRequest(huge, { max: 5000 });
  assert.ok(regionAreaKm2(region) <= PELYR_MAX_AREA_KM2);
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, 'https://api.pelyr.com/v1/vessels');
  assert.equal(parsed.searchParams.get('max'), '1000');
  const [west, south, east, north] = parsed.searchParams.get('bbox').split(',').map(Number);
  assert.ok(west < east && south < north);
  assert.ok(west >= -180 && east <= 180 && south >= -90 && north <= 90);
  // The key never appears in the URL.
  assert.doesNotMatch(url, /key|token|Bearer/i);

  const small = pelyrVesselsRequest(PELYR_DEFAULT_REGION, { max: 250 });
  const smallUrl = new URL(small.url);
  assert.equal(smallUrl.searchParams.get('max'), '250');
  assert.equal(smallUrl.searchParams.get('bbox'), '103.5,1,104.3,1.6');
  assert.equal(pelyrVesselsRequest(PELYR_DEFAULT_REGION, { max: -5 }).url.includes('max=1'), true);
});

test('buildPelyrSubscribeFrame asks for minimal position fields in one clamped box', () => {
  const frame = buildPelyrSubscribeFrame({ label: 'Huge', south: -60, west: -120, north: 60, east: 120 });
  assert.equal(frame.type, 'subscribe');
  assert.equal(frame.id, 'gev-map');
  assert.equal(frame.fields, 'position');
  assert.deepEqual(frame.msg_types, [1, 2, 3, 18, 19]);
  assert.equal(frame.bbox.length, 1);
  const [box] = frame.bbox;
  assert.ok(box.west < box.east && box.south < box.north);
  assert.ok(regionAreaKm2({ south: box.south, west: box.west, north: box.north, east: box.east }) <= PELYR_MAX_AREA_KM2);
  // A second id can be requested for a dynamic per-viewer subscription.
  assert.equal(buildPelyrSubscribeFrame(PELYR_DEFAULT_REGION, { id: 'viewer' }).id, 'viewer');
});

test('normalizePelyrVesselsResponse keeps only minimal map-display fields and caps at 1000', () => {
  const payload = {
    generated_at: '2027-01-01T02:30:00Z',
    count: 2,
    truncated: false,
    vessels: [
      {
        mmsi: 525024097,
        position: {
          lat: 1.0774, lon: 103.8978, sog: 0.2, cog: 360, heading: 511,
          nav_status: 8, rot: null, pos_accuracy: true, msg_type: 1,
          ts: '2027-01-01T02:29:38Z', license: '1', plausibility: 'high', flags: [],
        },
        static: {
          name: 'CAPITOL T2001', type: 80, imo: 9612345, callsign: '9V1234',
          dest: 'SINGAPORE', draught: 12.1, eta: '01-02T10:00', length: 180,
          beam: 30, ts: '2027-01-01T01:00:00Z', license: '100',
        },
      },
      {
        mmsi: '230000001',
        position: { lat: 60.15, lon: 24.9, sog: 8.5, cog: 90, heading: 91, ts: '2027-01-01T02:30:02Z', license: '100' },
        // static omitted entirely (documented upstream shape)
      },
      { mmsi: 111111111, position: { lat: 'nope', lon: 10 } },
      { mmsi: '', position: { lat: 1, lon: 2 } },
    ],
  };
  const result = normalizePelyrVesselsResponse(payload, { maxRows: 1000 });
  assert.equal(result.count, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.generatedAt, '2027-01-01T02:30:00Z');
  assert.equal(result.rows.length, 2);
  // Sorted newest first.
  assert.equal(result.rows[0].mmsi, '230000001');
  assert.equal(result.rows[0].name, 'MMSI 230000001');
  const owLike = result.rows[1];
  assert.equal(owLike.mmsi, '525024097');
  assert.equal(owLike.name, 'CAPITOL T2001');
  assert.equal(owLike.type, '80');
  assert.equal(owLike.imo, '9612345');
  assert.equal(owLike.destination, 'SINGAPORE');
  assert.equal(owLike.speed, 0.2);
  assert.equal(owLike.course, 0);
  assert.equal(owLike.heading, null);
  assert.equal(owLike.last_position_UTC, '2027-01-01T02:29:38.000Z');
  assert.equal(owLike.last_position_epoch, Math.floor(Date.parse('2027-01-01T02:29:38Z') / 1000));
  // Raw Pelyr record fields are never relayed to the browser.
  for (const row of result.rows) {
    assert.deepEqual(Object.keys(row).sort(), [
      'course', 'destination', 'heading', 'imo', 'last_position_UTC', 'last_position_epoch',
      'lat', 'lon', 'mmsi', 'name', 'speed', 'type',
    ]);
  }
  assert.doesNotMatch(JSON.stringify(result.rows), /plausibility|"flags"|"license"|callsign|draught|h3_r10|dedupe_key/);

  // Free plan: a response with more than 1,000 vessels is capped.
  const many = {
    vessels: Array.from({ length: 1200 }, (_, index) => ({
      mmsi: 200000000 + index,
      position: { lat: 1.2, lon: 103.8, ts: '2027-01-01T02:30:00Z' },
    })),
  };
  const capped = normalizePelyrVesselsResponse(many);
  assert.equal(capped.rows.length, 1000);
  assert.equal(capped.count, 1000);
});

test('normalizePelyrPositionFrame keeps the 8-field position frame and ignores the rest', () => {
  const frame = {
    type: 'position',
    id: '1755183845123-0',
    license: '100',
    data: {
      mmsi: 230123456, msg_type: 1, lat: 60.161234, lon: 24.934567,
      sog: 12.3, cog: 45.6, heading: 47, rx_ts: '2027-01-01T02:29:40Z',
    },
  };
  const row = normalizePelyrPositionFrame(frame);
  assert.equal(row.mmsi, '230123456');
  assert.equal(row.lat, 60.161234);
  assert.equal(row.speed, 12.3);
  assert.equal(row.course, 45.6);
  assert.equal(row.heading, 47);
  assert.equal(row.last_position_UTC, '2027-01-01T02:29:40.000Z');
  assert.doesNotMatch(JSON.stringify(row), /msg_type|license|rx_ts|dedupe_key/);

  assert.equal(normalizePelyrPositionFrame({ type: 'welcome' }), null);
  assert.equal(normalizePelyrPositionFrame({ type: 'position', data: { mmsi: 1, msg_type: 5, lat: 1, lon: 2 } }), null);
  assert.equal(normalizePelyrPositionFrame({ type: 'position', data: { mmsi: 1, msg_type: 1, lat: 999, lon: 2 } }), null);
});

test('pelyrWelcomeAttributions resolves the required credit lines', () => {
  const welcome = {
    sources: [
      { id: '0', license: 'NOASSERTION', source: '', attribution: '' },
      { id: '1', license: 'LicenseRef-Pelyr-2.0', source: 'Pelyr', attribution: 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0' },
      { id: '100', license: 'CC-BY-4.0', source: '', attribution: 'Traffic data from Fintraffic / digitraffic.fi, licence CC BY 4.0' },
      { id: '101', license: 'NLOD', source: '', attribution: 'Data delivered by BarentsWatch' },
    ],
  };
  const lines = pelyrWelcomeAttributions(welcome);
  assert.ok(lines.includes('AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0'));
  assert.ok(lines.some((line) => /Fintraffic/.test(line)));
  assert.ok(lines.some((line) => /BarentsWatch/.test(line)));
  assert.equal(pelyrWelcomeAttributions(null).length, 0);
});
