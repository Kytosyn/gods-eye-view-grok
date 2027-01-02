// @ts-nocheck
// Unit tests for the multi-source AIS rules: free-plan region limits
// (Open Waters ≤400 sq deg / 20° per side; Pelyr ≤3.5M km²), viewer-region
// resolution, MMSI de-duplication and the merged payload builder.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPEN_WATERS_DEFAULT_REGION,
  OPEN_WATERS_MAX_AREA_DEG2,
  OPEN_WATERS_MAX_SPAN_DEG,
  OPEN_WATERS_SOURCE_ID,
  OPEN_WATERS_SOURCE_LABEL,
  PELYR_MAX_AREA_KM2,
  PELYR_SOURCE_ID,
  PELYR_SOURCE_LABEL,
  DIGITRAFFIC_SOURCE_ID,
  DIGITRAFFIC_SOURCE_LABEL,
  OPEN_WATERS_VIEWER_SPAN_DEG,
  buildMultiSourceAisPayload,
  buildStreamSubscription,
  clampRegion,
  clampRegionKm2,
  dedupeVesselsByMmsi,
  formatRegionBounds,
  formatRegionLabel,
  regionAreaDeg2,
  regionAreaKm2,
  regionContains,
  regionKey,
  resolveViewerRegion,
} from './aisSources.js';

test('the Singapore default region is bounded well inside the free-plan limit', () => {
  assert.equal(OPEN_WATERS_DEFAULT_REGION.label, 'Singapore');
  assert.ok(regionAreaDeg2(OPEN_WATERS_DEFAULT_REGION) > 0);
  assert.ok(regionAreaDeg2(OPEN_WATERS_DEFAULT_REGION) <= OPEN_WATERS_MAX_AREA_DEG2);
  assert.ok(OPEN_WATERS_DEFAULT_REGION.north - OPEN_WATERS_DEFAULT_REGION.south <= OPEN_WATERS_MAX_SPAN_DEG);
  assert.ok(OPEN_WATERS_DEFAULT_REGION.east - OPEN_WATERS_DEFAULT_REGION.west <= OPEN_WATERS_MAX_SPAN_DEG);
  assert.equal(formatRegionBounds(OPEN_WATERS_DEFAULT_REGION), '1.00–1.60°N, 103.50–104.30°E');
  assert.equal(formatRegionLabel(OPEN_WATERS_DEFAULT_REGION), 'Singapore (1.00–1.60°N, 103.50–104.30°E)');
});

test('region area helpers agree on order of magnitude', () => {
  const oneDegree = { south: 0, west: 0, north: 1, east: 1 };
  assert.equal(regionAreaDeg2(oneDegree), 1);
  const km2 = regionAreaKm2(oneDegree);
  // ~111.2 km per degree at the equator → ~12,400 km².
  assert.ok(km2 > 12000 && km2 < 12500, `unexpected 1°x1° km2: ${km2}`);
  const big = { south: 0, west: 0, north: 10, east: 10 };
  assert.ok(regionAreaKm2(big) > regionAreaKm2(oneDegree) * 99);
});

test('clampRegion narrows an over-limit box to ≤400 sq deg and ≤20° per side', () => {
  const worldwide = { label: 'World', south: -90, west: -180, north: 90, east: 180 };
  const clamped = clampRegion(worldwide);
  assert.ok(regionAreaDeg2(clamped) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);
  assert.ok(clamped.north - clamped.south <= OPEN_WATERS_MAX_SPAN_DEG + 1e-6);
  assert.ok(clamped.east - clamped.west <= OPEN_WATERS_MAX_SPAN_DEG + 1e-6);
  assert.ok(clamped.south >= -90 && clamped.north <= 90);
  assert.ok(clamped.west >= -180 && clamped.east <= 180);

  // A 40°x40° box is shrunk around its centre, not moved to a corner.
  const centred = clampRegion({ label: 'Wide', south: 0, west: 0, north: 40, east: 40 });
  assert.ok(regionAreaDeg2(centred) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);
  assert.ok(Math.abs((centred.south + centred.north) / 2 - 20) < 0.01);
  assert.ok(Math.abs((centred.west + centred.east) / 2 - 20) < 0.01);

  // Invalid input falls back to the Singapore default.
  assert.deepEqual(clampRegion({ label: 'x', south: NaN, west: 0, north: 1, east: 1 }), { ...OPEN_WATERS_DEFAULT_REGION });
});

test('clampRegion never crosses the antimeridian; it shifts the box inward', () => {
  const clamped = clampRegion({ label: 'Dateline', south: 0, west: 170, north: 20, east: 200 });
  assert.ok(clamped.east <= 180);
  assert.ok(clamped.west >= -180);
  assert.ok(regionAreaDeg2(clamped) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);
});

test('clampRegionKm2 keeps a region inside Pelyr Free 3,500,000 km²', () => {
  const huge = { label: 'Huge', south: -60, west: -120, north: 60, east: 120 };
  const clamped = clampRegionKm2(huge);
  assert.ok(regionAreaKm2(clamped) <= PELYR_MAX_AREA_KM2);
  assert.ok(regionAreaKm2(clamped) > PELYR_MAX_AREA_KM2 * 0.9);
  // Small regions pass through untouched apart from rounding.
  const small = clampRegionKm2(OPEN_WATERS_DEFAULT_REGION);
  assert.ok(regionAreaKm2(small) < 10000);
  assert.equal(small.label, OPEN_WATERS_DEFAULT_REGION.label);
});

test('resolveViewerRegion defaults to Singapore and follows viewer lat/lon', () => {
  assert.deepEqual(resolveViewerRegion(null), { ...OPEN_WATERS_DEFAULT_REGION });
  assert.deepEqual(resolveViewerRegion(new URLSearchParams('')), { ...OPEN_WATERS_DEFAULT_REGION });

  const singapore = resolveViewerRegion(new URLSearchParams('lat=1.30&lon=103.90'));
  assert.equal(singapore.label, 'Viewer 1.30°N 103.90°E');
  assert.ok(singapore.south <= 1.30 && singapore.north >= 1.30);
  assert.ok(singapore.west <= 103.90 && singapore.east >= 103.90);
  assert.ok(regionAreaDeg2(singapore) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);
  assert.equal(singapore.north - singapore.south, OPEN_WATERS_VIEWER_SPAN_DEG);

  const north = resolveViewerRegion(new URLSearchParams('lat=60.17&lon=24.94'));
  assert.ok(north.south < 60.17 && north.north > 60.17);
  assert.ok(regionAreaDeg2(north) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);

  // A box clipped at the pole still stays valid and inside the limits.
  const polar = resolveViewerRegion(new URLSearchParams('lat=89&lon=10'));
  assert.ok(polar.north <= 90 && polar.south >= -90);
  assert.ok(regionAreaDeg2(polar) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);

  // Invalid viewer coordinates fall through to the default region.
  assert.deepEqual(resolveViewerRegion(new URLSearchParams('lat=nope&lon=103.9')), { ...OPEN_WATERS_DEFAULT_REGION });
});

test('resolveViewerRegion clamps an explicit over-limit bbox', () => {
  const clamped = resolveViewerRegion(new URLSearchParams('bbox=-90,-180,90,180'));
  assert.ok(regionAreaDeg2(clamped) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);
  assert.equal(clamped.label, 'Requested region');
  const exact = resolveViewerRegion(new URLSearchParams('bbox=51,5,52,7'));
  assert.equal(exact.south, 51);
  assert.equal(exact.west, 5);
  assert.equal(exact.north, 52);
  assert.equal(exact.east, 7);
});

test('buildStreamSubscription submits the Open Waters token with one clamped bbox', () => {
  const sub = buildStreamSubscription({
    token: 'unit-test-token',
    region: { label: 'World', south: -90, west: -180, north: 90, east: 180 },
    messageTypes: ['PositionReport', 'ShipStaticData'],
  });
  assert.equal(sub.APIKey, 'unit-test-token');
  assert.equal(sub.BoundingBoxes.length, 1);
  const [[[south, west], [north, east]]] = sub.BoundingBoxes;
  assert.ok((north - south) * (east - west) <= OPEN_WATERS_MAX_AREA_DEG2 + 1e-6);
  assert.ok(north - south <= OPEN_WATERS_MAX_SPAN_DEG + 1e-6);
  assert.deepEqual(sub.FilterMessageTypes, ['PositionReport', 'ShipStaticData']);
});

test('regionContains / regionKey are consistent helpers', () => {
  const outer = { south: 0, west: 100, north: 20, east: 120 };
  const inner = { south: 5, west: 105, north: 10, east: 110 };
  const outside = { south: 19, west: 119, north: 25, east: 125 };
  assert.equal(regionContains(outer, inner), true);
  assert.equal(regionContains(outer, outside), false);
  assert.equal(regionKey(outer), regionKey({ ...outer, label: 'other' }));
});

test('dedupeVesselsByMmsi keeps the freshest fix and breaks ties by source priority', () => {
  const rows = [
    { mmsi: '525024097', lat: 1.07, lon: 103.9, last_position_epoch: 100, source: 'openwaters' },
    { mmsi: '525024097', lat: 1.08, lon: 103.91, last_position_epoch: 200, source: 'pelyr' },
    { mmsi: '230000001', lat: 60.1, lon: 24.9, last_position_epoch: 150, source: 'digitraffic' },
    { mmsi: '230000001', lat: 60.2, lon: 24.8, last_position_epoch: 150, source: 'openwaters' },
    { mmsi: '999999999', lat: 0, lon: 0, source: 'pelyr' },
    { lat: 1, lon: 2, source: 'openwaters' },
  ];
  const deduped = dedupeVesselsByMmsi(rows);
  assert.equal(deduped.length, 4);
  const byMmsi = new Map(deduped.filter((row) => row.mmsi).map((row) => [row.mmsi, row]));
  assert.equal(byMmsi.get('525024097').last_position_epoch, 200);
  assert.equal(byMmsi.get('525024097').source, 'pelyr');
  // Equal freshness → Open Waters outranks Digitraffic.
  assert.equal(byMmsi.get('230000001').source, 'openwaters');
  // Newest first: the two fresh rows (200, 150) before the epoch-less rows.
  assert.equal(deduped[0].last_position_epoch, 200);
  assert.ok(deduped[1].last_position_epoch === 150);
  // Unkeyed row survives (rendered unkeyed by the client).
  assert.ok(deduped.some((row) => !row.mmsi));
});

test('buildMultiSourceAisPayload merges sources, annotates rows and never hides a healthy source', () => {
  const payload = buildMultiSourceAisPayload({
    maxRows: 500,
    now: 1_700_000_000_000,
    sources: [
      {
        id: OPEN_WATERS_SOURCE_ID,
        label: OPEN_WATERS_SOURCE_LABEL,
        status: 'live',
        region: { label: 'Singapore', south: 1, west: 103.5, north: 1.6, east: 104.3 },
        attribution: 'Open Waters AIS (https://openwaters.io/ais/)',
        rows: [
          { mmsi: '525024097', lat: 1.07, lon: 103.9, name: 'CAPITOL T2001', last_position_epoch: 1767225000, last_position_UTC: '2027-01-01T02:30:00.000Z' },
          { mmsi: '999000001', lat: 1.2, lon: 103.8, name: 'OW ONLY', last_position_epoch: 1767224990, last_position_UTC: '2027-01-01T02:29:50.000Z' },
        ],
      },
      {
        id: DIGITRAFFIC_SOURCE_ID,
        label: 'Digitraffic Open AIS (Baltic Sea)',
        status: 'live',
        region: null,
        coverage: 'Baltic Sea',
        attribution: 'Fintraffic Digitraffic open AIS data (CC BY 4.0)',
        rows: [
          { mmsi: '230000001', lat: 60.15, lon: 24.9, name: 'TEST VESSEL', last_position_epoch: 1767225001, last_position_UTC: '2027-01-01T02:30:01.000Z' },
        ],
      },
      {
        id: PELYR_SOURCE_ID,
        label: 'Pelyr AIS',
        status: 'down',
        region: null,
        coverage: 'disabled',
        attribution: 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0',
        error: 'Pelyr API HTTP 503',
        rows: [],
      },
    ],
  });

  assert.equal(payload.status, 'live');
  assert.equal(payload.error, null);
  assert.equal(payload.rows.length, 3);
  const sources = new Map(payload.sources.map((entry) => [entry.id, entry]));
  assert.equal(sources.get('openwaters').rowCount, 2);
  assert.equal(sources.get('openwaters').coverage, 'Singapore (1.00–1.60°N, 103.50–104.30°E)');
  assert.equal(sources.get('digitraffic').coverage, 'Baltic Sea');
  assert.equal(sources.get('pelyr').status, 'down');
  assert.equal(sources.get('pelyr').error, 'Pelyr API HTTP 503');
  // A down source with zero rows stays out of the combined layer label.
  assert.doesNotMatch(payload.sourceLabel, /Pelyr/);

  // Rows carry their own source labels — accuracy survives the merge.
  const owRow = payload.rows.find((row) => row.mmsi === '999000001');
  assert.equal(owRow.source, 'openwaters');
  assert.equal(owRow.sourceLabel, 'Open Waters AIS');
  const dgRow = payload.rows.find((row) => row.mmsi === '230000001');
  assert.equal(dgRow.source, 'digitraffic');
  assert.equal(dgRow.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');

  // Labels/credits: Open Waters result is never labelled AISStream.
  assert.match(payload.sourceLabel, /Open Waters AIS/);
  assert.match(payload.sourceLabel, /Digitraffic Open AIS/);
  assert.doesNotMatch(JSON.stringify(payload), /AISStream/);
  assert.match(payload.attribution, /Open Waters AIS/);
  assert.match(payload.attribution, /Fintraffic Digitraffic open AIS data \(CC BY 4\.0\)/);
  // A down source with zero rows is not credited in the combined attribution;
  // its own sources[] entry still carries its required credit.
  assert.doesNotMatch(payload.attribution, /Pelyr/);
  assert.equal(sources.get('pelyr').attribution, 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0');

  // Overlapping MMSIs de-duplicate in the merge.
  const merged = buildMultiSourceAisPayload({
    sources: [
      {
        id: 'openwaters', label: 'Open Waters AIS', status: 'live',
        rows: [{ mmsi: '525024097', last_position_epoch: 100, source: 'openwaters' }],
      },
      {
        id: 'digitraffic', label: 'Digitraffic Open AIS (Baltic Sea)', status: 'live',
        rows: [{ mmsi: '525024097', last_position_epoch: 50, source: 'digitraffic' }],
      },
    ],
  });
  assert.equal(merged.rows.length, 1);
  assert.equal(merged.rows[0].source, 'openwaters');
});

test('buildMultiSourceAisPayload reports down only when every source is down', () => {
  const connecting = buildMultiSourceAisPayload({
    sources: [
      { id: 'openwaters', label: 'Open Waters AIS', status: 'connecting', rows: [] },
      { id: 'digitraffic', label: 'Digitraffic Open AIS (Baltic Sea)', status: 'live', rows: [{ mmsi: '1', lat: 1, lon: 1 }] },
    ],
  });
  assert.equal(connecting.status, 'live');
  assert.equal(connecting.rows.length, 1);

  const down = buildMultiSourceAisPayload({
    sources: [
      { id: 'openwaters', label: 'Open Waters AIS', status: 'down', error: 'Open Waters upgrade failed (HTTP 500)', rows: [] },
      { id: 'digitraffic', label: 'Digitraffic Open AIS (Baltic Sea)', status: 'down', error: 'Digitraffic AIS unavailable', rows: [] },
    ],
  });
  assert.equal(down.status, 'down');
  assert.equal(down.rows.length, 0);
  assert.match(down.error, /HTTP 500|Digitraffic/);
  assert.equal(down.refreshing, true);
});

test('buildMultiSourceAisPayload sourceLabel names only contributing sources (Open Waters unsupported, 0 rows)', () => {
  // The production post-PR-#26 shape: Open Waters reports "unsupported" with
  // zero rows; Digitraffic is live. The combined layer label must not imply
  // Open Waters contributes, while its real status stays in sources[].
  const payload = buildMultiSourceAisPayload({
    sources: [
      {
        id: 'openwaters',
        label: 'Open Waters AIS',
        status: 'unsupported',
        error: 'Node WebSocket transport is unavailable',
        coverage: 'Viewer 1.29°N 103.85°E',
        rows: [],
      },
      {
        id: 'digitraffic',
        label: 'Digitraffic Open AIS (Baltic Sea)',
        status: 'live',
        coverage: 'Baltic Sea',
        rows: [{ mmsi: '230000001', lat: 60.15, lon: 24.9 }],
      },
    ],
  });
  assert.equal(payload.status, 'live');
  assert.equal(payload.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
  const ow = payload.sources.find((entry) => entry.id === 'openwaters');
  assert.equal(ow.status, 'unsupported');
  assert.equal(ow.rowCount, 0);
  assert.equal(ow.error, 'Node WebSocket transport is unavailable');

  // When Open Waters does deliver rows, it is named alongside Digitraffic.
  const live = buildMultiSourceAisPayload({
    sources: [
      { id: 'openwaters', label: 'Open Waters AIS', status: 'live', rows: [{ mmsi: '525024097', lat: 1.29, lon: 103.85 }] },
      { id: 'digitraffic', label: 'Digitraffic Open AIS (Baltic Sea)', status: 'live', rows: [{ mmsi: '230000001', lat: 60.15, lon: 24.9 }] },
    ],
  });
  assert.equal(live.sourceLabel, 'Open Waters AIS + Digitraffic Open AIS (Baltic Sea)');
});

test('buildMultiSourceAisPayload attribution credits only contributing sources (disabled Pelyr never credited)', () => {
  const pelyrCredit = 'AIS data from Pelyr (pelyr.com), Pelyr Data Licence 2.0 (https://pelyr.com/pelyr-data-license); source credits: Fintraffic / digitraffic.fi — CC BY 4.0; BarentsWatch — NLOD; Other Pelyr sources — per Pelyr /v1/sources (CC0 / ODbL where stated)';
  const owCredit = 'Open Waters AIS (https://openwaters.io/ais/); source credits: Norway NLOD; Finland CC BY 4.0';
  const dgCredit = 'Fintraffic Digitraffic open AIS data (CC BY 4.0)';

  // Production shape: Pelyr entry reported (key present) but disabled by flag
  // with zero rows; Open Waters live with rows; Digitraffic live with rows.
  const payload = buildMultiSourceAisPayload({
    sources: [
      { id: OPEN_WATERS_SOURCE_ID, label: OPEN_WATERS_SOURCE_LABEL, status: 'live', attribution: owCredit, rows: [{ mmsi: '525024097', lat: 1.29, lon: 103.85, last_position_epoch: 500 }] },
      { id: DIGITRAFFIC_SOURCE_ID, label: DIGITRAFFIC_SOURCE_LABEL, status: 'live', attribution: dgCredit, rows: [{ mmsi: '230000001', lat: 60.15, lon: 24.9, last_position_epoch: 400 }] },
      {
        id: PELYR_SOURCE_ID, label: PELYR_SOURCE_LABEL, status: 'disabled', attribution: pelyrCredit,
        error: 'Pelyr is disabled by flag (PELYR_ENABLED is not 1) until licensing is confirmed', rows: [],
      },
    ],
  });
  assert.equal(payload.attribution, `${owCredit}; ${dgCredit}`);
  assert.doesNotMatch(payload.attribution, /Pelyr/);
  assert.doesNotMatch(payload.attribution, /Pelyr Data Licence/);
  assert.doesNotMatch(payload.attribution, /BarentsWatch/);
  // The per-source entry keeps its own required credit intact.
  const pelyrEntry = payload.sources.find((entry) => entry.id === PELYR_SOURCE_ID);
  assert.equal(pelyrEntry.status, 'disabled');
  assert.equal(pelyrEntry.rowCount, 0);
  assert.equal(pelyrEntry.attribution, pelyrCredit);

  // A stale source still carrying rows counts as contributing.
  const stale = buildMultiSourceAisPayload({
    sources: [
      { id: DIGITRAFFIC_SOURCE_ID, label: DIGITRAFFIC_SOURCE_LABEL, status: 'stale', attribution: dgCredit, rows: [{ mmsi: '230000001', lat: 60.15, lon: 24.9 }] },
      { id: PELYR_SOURCE_ID, label: PELYR_SOURCE_LABEL, status: 'disabled', attribution: pelyrCredit, rows: [] },
    ],
  });
  assert.equal(stale.attribution, dgCredit);

  // When Pelyr actually serves rows its credit is present in the combined string.
  const pelyrLive = buildMultiSourceAisPayload({
    sources: [
      { id: DIGITRAFFIC_SOURCE_ID, label: DIGITRAFFIC_SOURCE_LABEL, status: 'live', attribution: dgCredit, rows: [{ mmsi: '230000001', lat: 60.15, lon: 24.9 }] },
      { id: PELYR_SOURCE_ID, label: PELYR_SOURCE_LABEL, status: 'live', attribution: pelyrCredit, rows: [{ mmsi: '525024097', lat: 1.29, lon: 103.85 }] },
    ],
  });
  assert.match(pelyrLive.attribution, /AIS data from Pelyr \(pelyr\.com\), Pelyr Data Licence 2\.0/);
  assert.match(pelyrLive.attribution, /Fintraffic Digitraffic open AIS data/);

  // No source delivering yet: enabled sources may be credited, disabled ones never.
  const noneDelivering = buildMultiSourceAisPayload({
    sources: [
      { id: OPEN_WATERS_SOURCE_ID, label: OPEN_WATERS_SOURCE_LABEL, status: 'missing-key', attribution: owCredit, rows: [] },
      { id: DIGITRAFFIC_SOURCE_ID, label: DIGITRAFFIC_SOURCE_LABEL, status: 'down', attribution: dgCredit, rows: [] },
      { id: PELYR_SOURCE_ID, label: PELYR_SOURCE_LABEL, status: 'disabled', attribution: pelyrCredit, rows: [] },
    ],
  });
  assert.equal(noneDelivering.attribution, dgCredit);
  assert.doesNotMatch(noneDelivering.attribution, /Pelyr/);
  assert.doesNotMatch(noneDelivering.attribution, /Open Waters AIS/);

  // Every source disabled/unconfigured → no combined credit at all.
  const allDisabled = buildMultiSourceAisPayload({
    sources: [
      { id: OPEN_WATERS_SOURCE_ID, label: OPEN_WATERS_SOURCE_LABEL, status: 'missing-key', attribution: owCredit, rows: [] },
      { id: PELYR_SOURCE_ID, label: PELYR_SOURCE_LABEL, status: 'disabled', attribution: pelyrCredit, rows: [] },
    ],
  });
  assert.equal(allDisabled.attribution, '');
});

test('buildMultiSourceAisPayload caps rows at maxRows and sorts newest first', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    mmsi: String(100000000 + index),
    lat: 1,
    lon: 103,
    last_position_epoch: 1000 + index,
    last_position_UTC: new Date((1000 + index) * 1000).toISOString(),
  }));
  const payload = buildMultiSourceAisPayload({
    maxRows: 3,
    sources: [{ id: 'openwaters', label: 'Open Waters AIS', status: 'live', rows }],
  });
  assert.equal(payload.rows.length, 3);
  assert.deepEqual(payload.rows.map((row) => row.last_position_epoch), [1009, 1008, 1007]);
});
