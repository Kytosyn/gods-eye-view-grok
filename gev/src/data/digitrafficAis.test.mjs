// Unit tests for the keyless public AIS adapter (Fintraffic Digitraffic,
// Baltic Sea) and the vessel type vocabulary the layer displays (Stage 2).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIGITRAFFIC_ATTRIBUTION,
  DIGITRAFFIC_COVERAGE,
  DIGITRAFFIC_SOURCE_LABEL,
  indexDigitrafficMetadata,
  isTankerRow,
  normalizeAisCourse,
  normalizeAisHeading,
  normalizeDigitrafficAis,
} from './digitrafficAis.js';
import { normalizeVesselType, vesselTypeCss } from './vesselLabels.js';

test('source label and coverage stay honest about the Baltic-only keyless feed', () => {
  assert.equal(DIGITRAFFIC_SOURCE_LABEL, 'Digitraffic Open AIS (Baltic Sea)');
  assert.match(DIGITRAFFIC_ATTRIBUTION, /CC BY 4\.0/);
  assert.equal(DIGITRAFFIC_COVERAGE.region, 'Baltic Sea');
  assert.equal(DIGITRAFFIC_COVERAGE.keyless, true);
});

test('normalizeAisHeading treats 360..511 as not available', () => {
  assert.equal(normalizeAisHeading(0), 0);
  assert.equal(normalizeAisHeading(359), 359);
  assert.equal(normalizeAisHeading('120'), 120);
  assert.equal(normalizeAisHeading(360), null);
  assert.equal(normalizeAisHeading(511), null);
  assert.equal(normalizeAisHeading(-1), null);
  assert.equal(normalizeAisHeading(null), null);
  assert.equal(normalizeAisHeading(''), null);
  assert.equal(normalizeAisHeading('abc'), null);
});

test('normalizeAisCourse wraps 360 to 0 and rejects out-of-range', () => {
  assert.equal(normalizeAisCourse(0), 0);
  assert.equal(normalizeAisCourse(180.5), 180.5);
  assert.equal(normalizeAisCourse('90'), 90);
  assert.equal(normalizeAisCourse(360), 0);
  assert.equal(normalizeAisCourse(361), null);
  assert.equal(normalizeAisCourse(-5), null);
  assert.equal(normalizeAisCourse(undefined), null);
});

test('indexDigitrafficMetadata keys vessels by MMSI string and ignores junk', () => {
  const map = indexDigitrafficMetadata([
    { mmsi: 2300001, name: 'A' },
    { mmsi: '2300002', name: 'B' },
    { name: 'no-mmsi' },
    null,
    { mmsi: ' 2300001 ', name: 'A2' },
  ]);
  assert.equal(map.size, 2);
  assert.equal(map.get('2300001').name, 'A2');
  assert.equal(map.get('2300002').name, 'B');
  assert.equal(indexDigitrafficMetadata(null).size, 0);
});

test('normalizeDigitrafficAis emits the AISStream row shape, sorted newest first', () => {
  const locations = {
    type: 'FeatureCollection',
    features: [
      {
        mmsi: 2300001,
        geometry: { coordinates: [24.9, 60.1] },
        properties: { timestampExternal: 1700000000000, sog: 12.5, cog: 360, heading: 511 },
      },
      {
        mmsi: '2300002',
        geometry: { coordinates: [25.0, 60.2] },
        properties: { timestampExternal: 1700000100000, sog: null, cog: 90, heading: 45 },
      },
      { mmsi: '2300003', geometry: { coordinates: [999, 60] }, properties: { timestampExternal: 1700000200000 } },
      { mmsi: '', geometry: { coordinates: [25, 60] }, properties: {} },
      { mmsi: '2300004', geometry: { coordinates: [10, 95] }, properties: {} },
      { mmsi: '2300005', geometry: { coordinates: [10, 60] }, properties: {} },
    ],
  };
  const meta = [
    { mmsi: 2300001, name: 'MT TANKER ONE', imo: 9876543, shipType: 80, destination: 'HELSINKI' },
    { mmsi: 2300002, name: '', imo: 0, shipType: 70 },
  ];
  const rows = normalizeDigitrafficAis(locations, meta);
  assert.equal(rows.length, 3);

  // Newest fix first; the row without a timestamp sorts last.
  assert.deepEqual(rows.map((r) => r.mmsi), ['2300002', '2300001', '2300005']);

  const tanker = rows[1];
  assert.deepEqual(Object.keys(tanker), [
    'mmsi',
    'lat',
    'lon',
    'name',
    'imo',
    'type',
    'destination',
    'speed',
    'course',
    'heading',
    'last_position_UTC',
    'last_position_epoch',
  ]);
  assert.equal(tanker.lat, 60.1);
  assert.equal(tanker.lon, 24.9);
  assert.equal(tanker.name, 'MT TANKER ONE');
  assert.equal(tanker.imo, '9876543');
  assert.equal(tanker.type, '80');
  assert.equal(tanker.destination, 'HELSINKI');
  assert.equal(tanker.speed, 12.5);
  assert.equal(tanker.course, 0);
  assert.equal(tanker.heading, null);
  assert.equal(tanker.last_position_UTC, '2023-11-14T22:13:20.000Z');
  assert.equal(tanker.last_position_epoch, 1700000000);
  assert.equal(isTankerRow(tanker), true);

  const cargo = rows[0];
  assert.equal(cargo.name, 'MMSI 2300002');
  assert.equal(cargo.imo, '');
  assert.equal(cargo.type, '70');
  assert.equal(cargo.destination, '');
  assert.equal(cargo.speed, null);
  assert.equal(cargo.course, 90);
  assert.equal(cargo.heading, 45);
  assert.equal(cargo.last_position_epoch, 1700000100);
  assert.equal(isTankerRow(cargo), false);

  const untimed = rows[2];
  assert.equal(untimed.name, 'MMSI 2300005');
  assert.equal(untimed.last_position_UTC, null);
  assert.equal(untimed.last_position_epoch, null);
});

test('normalizeDigitrafficAis accepts an indexed metadata Map and respects maxRows', () => {
  const map = indexDigitrafficMetadata([{ mmsi: 1, name: 'ONE', shipType: 81 }]);
  const locations = {
    features: [
      { mmsi: 1, geometry: { coordinates: [20, 59] }, properties: { timestampExternal: 1000 } },
      { mmsi: 2, geometry: { coordinates: [21, 59] }, properties: { timestampExternal: 2000 } },
    ],
  };
  const one = normalizeDigitrafficAis(locations, map, { maxRows: 1 });
  assert.equal(one.length, 1);
  assert.equal(one[0].mmsi, '1');
  assert.equal(one[0].name, 'ONE');
  assert.equal(isTankerRow(one[0]), true);
  assert.equal(isTankerRow({ type: '89' }), true);
  assert.equal(isTankerRow({ type: '79' }), false);
  assert.equal(isTankerRow({ type: '' }), false);
  assert.equal(isTankerRow(null), false);

  assert.deepEqual(normalizeDigitrafficAis(null, null), []);
  assert.deepEqual(normalizeDigitrafficAis({ features: 'nope' }, []), []);
});

test('vessel labels map AIS numeric ship types, including 80-89 → TANKER', () => {
  assert.equal(normalizeVesselType('80'), 'TANKER');
  assert.equal(normalizeVesselType('89'), 'TANKER');
  assert.equal(normalizeVesselType('70'), 'CARGO');
  assert.equal(normalizeVesselType('71'), 'CARGO');
  assert.equal(normalizeVesselType('60'), 'PASSENGER');
  assert.equal(normalizeVesselType('30'), 'FISHING');
  assert.equal(normalizeVesselType('52'), 'TUG');
  assert.equal(normalizeVesselType('55'), 'LAW ENFORCE');
  assert.equal(normalizeVesselType('99'), 'OTHER');
  assert.equal(normalizeVesselType('0'), '');
  assert.equal(normalizeVesselType(''), '');
  assert.equal(normalizeVesselType('TANKER'), 'TANKER');
  assert.equal(vesselTypeCss('80'), '#ffb347');
  assert.equal(vesselTypeCss('70'), '#39d5ff');
});
