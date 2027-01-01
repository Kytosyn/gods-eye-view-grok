// Unit tests for the keyless AIS coverage boundary (Baltic Sea only) and the
// honest coverage notices the vessel layer surfaces (CoS review cycle 5).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KEYLESS_AIS_COVERAGE_NOTE,
  VESSEL_COVERAGE_EXTENT,
  aisSourceRegionSummary,
  classifyCoverageView,
  coverageExtentDegrees,
  keylessCoverageRegion,
  normalizeAisCoverage,
  normalizeAisSources,
  vesselCoverageNotice,
} from './vesselCoverage.js';
import { DIGITRAFFIC_COVERAGE } from './digitrafficAis.js';
import { DataLayerManager, layerFeedState } from './manager.js';

const HELSINKI = { lat: 60.17, lon: 24.94 };
const GULF_OF_MEXICO = { lat: 27.5, lon: -90.0 };
const RED_SEA = { lat: 20.0, lon: 38.5 };
const SOUTH_CHINA_SEA = { lat: 15.0, lon: 115.0 };

test('coverage extent bounds the Baltic Sea and excludes other seas', () => {
  assert.equal(VESSEL_COVERAGE_EXTENT.region, 'Baltic Sea');
  assert.equal(classifyCoverageView(HELSINKI), 'inside');
  assert.equal(classifyCoverageView({ lat: 60.17, lon: 24.94 }), 'inside');
  assert.equal(classifyCoverageView({ lat: 59.5, lon: 20.0 }), 'inside'); // central Baltic
  assert.equal(classifyCoverageView(GULF_OF_MEXICO), 'outside');
  assert.equal(classifyCoverageView(RED_SEA), 'outside');
  assert.equal(classifyCoverageView(SOUTH_CHINA_SEA), 'outside');
  // Extent corners count as inside; just beyond them is outside.
  const e = VESSEL_COVERAGE_EXTENT;
  assert.equal(classifyCoverageView({ lat: e.minLat, lon: e.minLon }), 'inside');
  assert.equal(classifyCoverageView({ lat: e.maxLat, lon: e.maxLon }), 'inside');
  assert.equal(classifyCoverageView({ lat: e.minLat - 0.01, lon: e.minLon }), 'outside');
  assert.equal(classifyCoverageView({ lat: e.maxLat + 0.01, lon: e.maxLon }), 'outside');
  assert.equal(classifyCoverageView({ lat: e.minLat, lon: e.maxLon + 0.01 }), 'outside');
  assert.deepEqual(coverageExtentDegrees(), [e.minLon, e.minLat, e.maxLon, e.maxLat]);
});

test('classifyCoverageView reports unknown for an unplaceable camera view', () => {
  assert.equal(classifyCoverageView(null), 'unknown');
  assert.equal(classifyCoverageView(undefined), 'unknown');
  assert.equal(classifyCoverageView({}), 'unknown');
  assert.equal(classifyCoverageView({ lat: null, lon: 24.9 }), 'unknown');
  assert.equal(classifyCoverageView({ lat: 60, lon: '' }), 'unknown');
  assert.equal(classifyCoverageView({ lat: 'nope', lon: 24.9 }), 'unknown');
  assert.equal(classifyCoverageView({ lat: Number.NaN, lon: 24.9 }), 'unknown');
  assert.equal(classifyCoverageView({ lat: 95, lon: 24.9 }), 'unknown');
  assert.equal(classifyCoverageView('60,24'), 'unknown');
});

test('normalizeAisCoverage keeps only plain fields and rejects junk', () => {
  assert.deepEqual(normalizeAisCoverage(DIGITRAFFIC_COVERAGE), {
    region: 'Baltic Sea',
    keyless: true,
    note: 'Keyless public AIS (Fintraffic Digitraffic) covers the Baltic Sea. Set OPENWATERS_API_TOKEN for Open Waters AIS coverage.',
  });
  assert.deepEqual(normalizeAisCoverage({ region: ' Baltic Sea ', keyless: true }), {
    region: 'Baltic Sea',
    keyless: true,
    note: null,
  });
  assert.equal(normalizeAisCoverage(null), null);
  assert.equal(normalizeAisCoverage(undefined), null);
  assert.equal(normalizeAisCoverage('Baltic Sea'), null);
  assert.equal(normalizeAisCoverage([{ region: 'Baltic Sea' }]), null);
  assert.equal(normalizeAisCoverage({}), null);
  assert.equal(normalizeAisCoverage({ keyless: false }), null);
});

test('keylessCoverageRegion is set only for the keyless feed (keyed AISStream stays null)', () => {
  assert.equal(keylessCoverageRegion(DIGITRAFFIC_COVERAGE), 'Baltic Sea');
  assert.equal(keylessCoverageRegion({ region: 'Global', keyless: false }), null);
  assert.equal(keylessCoverageRegion(null), null);
  assert.equal(keylessCoverageRegion({ region: 'Baltic Sea' }), null);
});

test('vesselCoverageNotice is null when the keyless coverage boundary is absent', () => {
  assert.equal(vesselCoverageNotice({ coverage: null, camera: HELSINKI, count: 0 }), null);
  assert.equal(vesselCoverageNotice({ coverage: undefined, camera: HELSINKI, count: 0 }), null);
  assert.equal(vesselCoverageNotice({ coverage: { region: 'Global', keyless: false }, camera: HELSINKI }), null);
  assert.equal(vesselCoverageNotice(), null);
  // A keyed global feed never gets a Baltic-only notice, even over the Baltic.
  assert.equal(vesselCoverageNotice({ coverage: null, camera: GULF_OF_MEXICO, count: 0 }), null);
});

test('vesselCoverageNotice shows the standing Baltic note when the view is inside coverage', () => {
  const notice = vesselCoverageNotice({
    coverage: DIGITRAFFIC_COVERAGE,
    camera: HELSINKI,
    count: 757,
  });
  assert.equal(notice.region, 'Baltic Sea');
  assert.equal(notice.inExtent, 'inside');
  assert.equal(notice.outOfCoverage, false);
  assert.equal(notice.short, KEYLESS_AIS_COVERAGE_NOTE);
  assert.equal(notice.short, 'Baltic Sea only · Open Waters AIS needs OPENWATERS_API_TOKEN');
  assert.equal(notice.text, KEYLESS_AIS_COVERAGE_NOTE);
  assert.match(notice.note, /Set OPENWATERS_API_TOKEN for Open Waters AIS coverage/);
});

test('vesselCoverageNotice explains an empty vessel layer outside the Baltic extent', () => {
  for (const camera of [GULF_OF_MEXICO, RED_SEA, SOUTH_CHINA_SEA]) {
    const notice = vesselCoverageNotice({
      coverage: DIGITRAFFIC_COVERAGE,
      camera,
      count: 0,
    });
    assert.equal(notice.inExtent, 'outside');
    assert.equal(notice.outOfCoverage, true);
    assert.equal(notice.short, KEYLESS_AIS_COVERAGE_NOTE);
    assert.notEqual(notice.text, notice.short);
    assert.match(notice.text, /No vessels in this view/);
    assert.match(notice.text, /Baltic Sea only/);
    assert.match(notice.text, /OPENWATERS_API_TOKEN/);
  }
  // Vessels still loaded (Baltic rows from the feed) → keep the standing note.
  const loaded = vesselCoverageNotice({
    coverage: DIGITRAFFIC_COVERAGE,
    camera: GULF_OF_MEXICO,
    count: 757,
  });
  assert.equal(loaded.inExtent, 'outside');
  assert.equal(loaded.outOfCoverage, false);
  assert.equal(loaded.text, KEYLESS_AIS_COVERAGE_NOTE);
});

test('vesselCoverageNotice stays conservative when the camera view is unknown', () => {
  const notice = vesselCoverageNotice({
    coverage: DIGITRAFFIC_COVERAGE,
    camera: null,
    count: 0,
  });
  assert.equal(notice.inExtent, 'unknown');
  assert.equal(notice.outOfCoverage, false);
  assert.equal(notice.text, KEYLESS_AIS_COVERAGE_NOTE);
  // Missing camera/count arguments default to unknown + zero, still no "outside" claim.
  const bare = vesselCoverageNotice({ coverage: DIGITRAFFIC_COVERAGE });
  assert.equal(bare.inExtent, 'unknown');
  assert.equal(bare.outOfCoverage, false);
  assert.equal(bare.text, KEYLESS_AIS_COVERAGE_NOTE);
});

test('vesselCoverageNotice uses the payload region when it differs from the default extent', () => {
  const notice = vesselCoverageNotice({
    coverage: { region: 'Gulf of Bothnia', keyless: true },
    camera: GULF_OF_MEXICO,
    count: 0,
  });
  assert.equal(notice.region, 'Gulf of Bothnia');
  assert.equal(notice.outOfCoverage, true);
  assert.match(notice.text, /covers the Gulf of Bothnia only/);
  assert.equal(notice.short, 'Gulf of Bothnia only · Open Waters AIS needs OPENWATERS_API_TOKEN');
});

test('layerFeedState never stringifies a coverage object into [object Object]', () => {
  // Object coverage reads via .note, and the plain coverageNote string works.
  assert.equal(layerFeedState({ source: 'A', coverage: { note: 'adsb.lol' } }), 'fallback');
  assert.equal(layerFeedState({ source: 'A', coverageNote: 'adsb.lol fallback' }), 'fallback');
  assert.equal(
    layerFeedState({
      source: 'Digitraffic Open AIS (Baltic Sea)',
      coverageNote: KEYLESS_AIS_COVERAGE_NOTE,
      count: 761,
      lastUpdate: Date.now(),
    }),
    'nominal',
  );
  assert.equal(layerFeedState({ source: 'A', coverage: { note: 'Baltic Sea only' }, count: 3 }), 'nominal');
});

test('layer panel meta text shows the Baltic coverage note for the keyless feed', () => {
  const panel = Object.create(DataLayerManager.prototype);
  const baseStats = {
    count: 761,
    lastUpdate: Date.now(),
    source: 'Digitraffic Open AIS (Baltic Sea)',
    coverageNote: KEYLESS_AIS_COVERAGE_NOTE,
    coverageNotice: KEYLESS_AIS_COVERAGE_NOTE,
    coverageOutOfExtent: false,
  };
  const meta = panel._buildMetaText({ id: 'ais-live-vessels', name: 'Live AIS Vessels', enabled: true, stats: baseStats });
  assert.match(meta, /^Digitraffic Open AIS \(Baltic Sea\) · just now · Baltic Sea only · Open Waters AIS needs OPENWATERS_API_TOKEN$/);
  assert.doesNotMatch(meta, /\[object Object\]/);

  // Stale keyless feed keeps the coverage note after the retry countdown.
  const staleMeta = panel._buildMetaText({
    id: 'ais-live-vessels',
    name: 'Live AIS Vessels',
    enabled: true,
    stats: { ...baseStats, stale: true, retryInSec: 12 },
  });
  assert.match(staleMeta, /^STALE · Digitraffic Open AIS \(Baltic Sea\) · just now · retrying in 12s · Baltic Sea only/);

  // Empty layer outside the covered extent says why instead of a bare zero count.
  const outsideMeta = panel._buildMetaText({
    id: 'ais-live-vessels',
    name: 'Live AIS Vessels',
    enabled: true,
    stats: {
      count: 0,
      lastUpdate: null,
      source: 'Digitraffic Open AIS (Baltic Sea)',
      coverageNote: KEYLESS_AIS_COVERAGE_NOTE,
      coverageNotice: 'No vessels in this view — keyless public AIS covers the Baltic Sea only. Set OPENWATERS_API_TOKEN for Open Waters AIS coverage.',
      coverageOutOfExtent: true,
    },
  });
  assert.match(outsideMeta, /^ON · Digitraffic Open AIS \(Baltic Sea\) · No vessels in this view — keyless public AIS covers the Baltic Sea only/);
  assert.doesNotMatch(outsideMeta, /just now/);

  // No coverage fields (multi-source payload without per-source coverage /
  // other layers): panel text shows the reported source label only.
  const keyedMeta = panel._buildMetaText({
    id: 'ais-live-vessels',
    name: 'Live AIS Vessels',
    enabled: true,
    stats: { count: 42, lastUpdate: Date.now(), source: 'Live AIS (live)' },
  });
  assert.equal(keyedMeta, 'Live AIS (live) · just now');
});

// ── Multi-source payloads (Open Waters + Digitraffic + Pelyr) ───────────────

const MULTI_SOURCES = Object.freeze([
  {
    id: 'openwaters',
    label: 'Open Waters AIS',
    status: 'live',
    coverage: 'Singapore (1.00–1.60°N, 103.50–104.30°E)',
    region: { south: 1, west: 103.5, north: 1.6, east: 104.3 },
    attribution: 'Open Waters AIS (https://openwaters.io/ais/)',
    rowCount: 42,
  },
  {
    id: 'digitraffic',
    label: 'Digitraffic Open AIS (Baltic Sea)',
    status: 'live',
    coverage: 'Baltic Sea',
    region: null,
    attribution: 'Fintraffic Digitraffic open AIS data (CC BY 4.0)',
    rowCount: 757,
  },
]);

test('normalizeAisSources keeps only plain display fields and drops junk', () => {
  const normalized = normalizeAisSources([
    ...MULTI_SOURCES,
    { id: '', label: 'no id' },
    { id: 'x', label: '' },
    'garbage',
    { id: 'pelyr', label: 'Pelyr AIS', status: 'disabled', coverage: 'disabled', region: { south: 'nope' }, rowCount: 'NaN' },
  ]);
  assert.equal(normalized.length, 3);
  assert.deepEqual(normalized[0], {
    id: 'openwaters',
    label: 'Open Waters AIS',
    status: 'live',
    coverage: 'Singapore (1.00–1.60°N, 103.50–104.30°E)',
    attribution: 'Open Waters AIS (https://openwaters.io/ais/)',
    region: { south: 1, west: 103.5, north: 1.6, east: 104.3 },
    rowCount: 42,
  });
  assert.equal(normalized[1].region, null);
  assert.equal(normalized[2].region, null);
  assert.equal(normalized[2].rowCount, 0);
  assert.equal(normalizeAisSources(null).length, 0);
});

test('aisSourceRegionSummary says which regions each source covers and skips disabled ones', () => {
  const normalized = normalizeAisSources([
    ...MULTI_SOURCES,
    { id: 'pelyr', label: 'Pelyr AIS', status: 'disabled', coverage: 'disabled' },
    { id: 'openwaters2', label: 'Unconfigured', status: 'missing-key', coverage: 'not configured' },
  ]);
  const summary = aisSourceRegionSummary(normalized);
  assert.match(summary, /Open Waters AIS — Singapore \(1\.00–1\.60°N, 103\.50–104\.30°E\) · live/);
  assert.match(summary, /Digitraffic Open AIS \(Baltic Sea\) · live/);
  assert.doesNotMatch(summary, /Pelyr/);
  assert.doesNotMatch(summary, /Unconfigured/);

  // A non-live source carries its real status so the UI never implies it
  // contributes (production shape: Open Waters "unsupported", 0 rows).
  const degraded = aisSourceRegionSummary(normalizeAisSources([
    {
      id: 'openwaters',
      label: 'Open Waters AIS',
      status: 'unsupported',
      coverage: 'Viewer 1.29°N 103.85°E',
      rowCount: 0,
    },
    {
      id: 'digitraffic',
      label: 'Digitraffic Open AIS (Baltic Sea)',
      status: 'live',
      coverage: 'Baltic Sea',
      rowCount: 757,
    },
  ]));
  assert.match(degraded, /Open Waters AIS — Viewer 1\.29°N 103\.85°E · unsupported/);
  assert.match(degraded, /Digitraffic Open AIS \(Baltic Sea\) · live/);
  const notice = vesselCoverageNotice({ coverage: null, camera: null, count: 757, sources: [
    { id: 'openwaters', label: 'Open Waters AIS', status: 'unsupported', coverage: 'Viewer 1.29°N 103.85°E', rowCount: 0 },
    { id: 'digitraffic', label: 'Digitraffic Open AIS (Baltic Sea)', status: 'live', coverage: 'Baltic Sea', rowCount: 757 },
  ] });
  assert.match(notice.short, /Open Waters AIS — Viewer 1\.29°N 103\.85°E · unsupported/);
});

test('vesselCoverageNotice lists multi-source regions and explains an empty view', () => {
  const loaded = vesselCoverageNotice({ coverage: null, camera: null, count: 10, sources: MULTI_SOURCES });
  assert.equal(loaded.region, 'Multiple regions');
  assert.equal(loaded.outOfCoverage, false);
  assert.match(loaded.short, /Open Waters AIS — Singapore/);
  assert.match(loaded.short, /Digitraffic Open AIS \(Baltic Sea\)/);
  assert.equal(loaded.text, loaded.short);

  const empty = vesselCoverageNotice({ coverage: null, camera: null, count: 0, sources: MULTI_SOURCES });
  assert.equal(empty.outOfCoverage, true);
  assert.match(empty.text, /^No vessels in this view — live AIS sources cover: /);

  // Disabled sources alone produce no notice at all.
  assert.equal(
    vesselCoverageNotice({
      coverage: null,
      camera: null,
      count: 0,
      sources: [{ id: 'pelyr', label: 'Pelyr AIS', status: 'disabled', coverage: 'disabled' }],
    }),
    null,
  );
});
