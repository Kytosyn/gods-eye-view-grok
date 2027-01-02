// @ts-nocheck
/**
 * Unit tests for the pure viewport-region helpers behind /api/opensky
 * (card t_e2a2bddc: the live endpoint returned 503 because the primary
 * OpenSky fetches stall from Vercel and the adsb.lol fallback had no anchor
 * for bare-probe or bounding-box requests).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADSBLOL_MAX_RADIUS_NM,
  ADSBLOL_MIN_RADIUS_NM,
  OPENSKY_DEFAULT_ANCHOR,
  adsbLolPointTarget,
  bboxCoverRadiusNm,
  coverageLabelForBbox,
  coverageLabelForTarget,
  filterStatesToBbox,
  openSkyStatesUrl,
  parseOpenSkyBbox,
  preferRegionalSource,
  resolveOpenSkyRegion,
} from './openskyRegion.js';

const q = (query) => new URLSearchParams(query);

test('no parameters resolve to the app home view (Austin, TX) instead of an anchorless request', () => {
  const region = resolveOpenSkyRegion(q(''));
  assert.equal(region.source, 'default');
  assert.deepEqual(region.anchor, { lat: OPENSKY_DEFAULT_ANCHOR.lat, lon: OPENSKY_DEFAULT_ANCHOR.lon });
  assert.equal(region.anchor.lat, 30.2672);
  assert.equal(region.anchor.lon, -97.7431);
  assert.equal(region.bbox, null);
  assert.equal(region.radiusNm, ADSBLOL_MAX_RADIUS_NM);
  // The default region never invents a bounding box for OpenSky: the
  // worldwide snapshot stays the primary off Vercel.
  assert.equal(openSkyStatesUrl(region), 'https://opensky-network.org/api/states/all?extended=1');
});

test('lat/lon view anchor keeps the 250 nm radius and worldwide OpenSky URL', () => {
  const region = resolveOpenSkyRegion(q('lat=52.5200&lon=13.4050'));
  assert.equal(region.source, 'anchor');
  assert.deepEqual(region.anchor, { lat: 52.52, lon: 13.405 });
  assert.equal(region.bbox, null);
  assert.equal(region.radiusNm, 250);
  assert.equal(openSkyStatesUrl(region), 'https://opensky-network.org/api/states/all?extended=1');
});

test('out-of-range or malformed lat/lon falls back to the default region', () => {
  assert.equal(resolveOpenSkyRegion(q('lat=95&lon=13')).source, 'default');
  assert.equal(resolveOpenSkyRegion(q('lat=52&lon=200')).source, 'default');
  assert.equal(resolveOpenSkyRegion(q('lat=abc&lon=13')).source, 'default');
  assert.equal(resolveOpenSkyRegion(q('lat=52')).source, 'default');
  // Only one half of a bbox is present → not a bbox; no lat/lon → default.
  assert.equal(resolveOpenSkyRegion(q('lamin=1&lomin=103&lamax=2')).source, 'default');
  assert.equal(resolveOpenSkyRegion(q('lamin=1&lomin=103&lamax=2')).bbox, null);
});

test('a valid bbox is forwarded to OpenSky and centres the regional anchor', () => {
  const region = resolveOpenSkyRegion(q('lamin=1&lomin=103&lamax=2&lomax=104'));
  assert.equal(region.source, 'bbox');
  assert.deepEqual(region.bbox, { lamin: 1, lomin: 103, lamax: 2, lomax: 104 });
  assert.deepEqual(region.anchor, { lat: 1.5, lon: 103.5 });
  assert.equal(
    openSkyStatesUrl(region),
    'https://opensky-network.org/api/states/all?extended=1&lamin=1&lomin=103&lamax=2&lomax=104',
  );
  // 0.5° lat = 30.02 nm, 0.5° lon at 1.5°N ≈ 30.01 nm → half-diagonal 42.45 nm.
  assert.equal(region.radiusNm, 43);
  assert.ok(region.radiusNm <= ADSBLOL_MAX_RADIUS_NM);
});

test('bbox wins over lat/lon when both are present; invalid boxes fall back to the anchor', () => {
  const both = resolveOpenSkyRegion(q('lat=52.5&lon=13.4&lamin=1&lomin=103&lamax=2&lomax=104'));
  assert.equal(both.source, 'bbox');
  assert.deepEqual(both.anchor, { lat: 1.5, lon: 103.5 });

  const reversed = resolveOpenSkyRegion(q('lat=52.5&lon=13.4&lamin=2&lomin=103&lamax=1&lomax=104'));
  assert.equal(reversed.source, 'anchor');
  assert.deepEqual(reversed.anchor, { lat: 52.5, lon: 13.4 });
  assert.equal(reversed.bbox, null);

  // Antimeridian-crossing boxes are rejected (adsb.lol has a single centre).
  assert.equal(parseOpenSkyBbox(q('lamin=-5&lomin=170&lamax=5&lomax=-170')), null);
  assert.equal(resolveOpenSkyRegion(q('lamin=-5&lomin=170&lamax=5&lomax=-170')).source, 'default');
  // Out-of-range coordinates are rejected.
  assert.equal(parseOpenSkyBbox(q('lamin=-95&lomin=1&lamax=2&lomax=3')), null);
  assert.equal(parseOpenSkyBbox(q('lamin=1&lomin=-181&lamax=2&lomax=3')), null);
});

test('a large bbox is clamped to adsb.lol 250 nm and a tiny box to the 25 nm floor', () => {
  const world = resolveOpenSkyRegion(q('lamin=-60&lomin=-180&lamax=60&lomax=180'));
  assert.equal(world.radiusNm, 250, 'covers as much of the box as adsb.lol allows, never more');
  const tiny = resolveOpenSkyRegion(q('lamin=51&lomin=0&lamax=51.01&lomax=0.01'));
  assert.equal(tiny.radiusNm, ADSBLOL_MIN_RADIUS_NM);
  assert.ok(bboxCoverRadiusNm(1.5, 103.5, { lamin: 1, lomin: 103, lamax: 2, lomax: 104 }) > 42);
});

test('adsbLolPointTarget snaps the anchor to the 0.25° grid and grows the radius to cover a bbox', () => {
  const anchor = adsbLolPointTarget(resolveOpenSkyRegion(q('lat=52.5200&lon=13.4050')));
  assert.deepEqual(anchor, {
    lat: 52.5,
    lon: 13.5,
    radiusNm: 250,
    url: 'https://api.adsb.lol/v2/lat/52.5/lon/13.5/dist/250',
  });

  const home = adsbLolPointTarget(resolveOpenSkyRegion(q('')));
  assert.equal(home.url, 'https://api.adsb.lol/v2/lat/30.25/lon/-97.75/dist/250');

  // A bbox whose centre sits next to a grid boundary: the snapped centre is
  // further from the corners, so the radius is measured from the snapped one.
  const bbox = resolveOpenSkyRegion(q('lamin=51.9&lomin=0.05&lamax=52.4&lomax=0.6'));
  const target = adsbLolPointTarget(bbox);
  assert.equal(target.lat, 52.25);
  assert.equal(target.lon, 0.25);
  assert.ok(target.radiusNm >= bboxCoverRadiusNm(target.lat, target.lon, bbox.bbox));
  assert.ok(target.radiusNm <= ADSBLOL_MAX_RADIUS_NM);
  assert.equal(target.url, `https://api.adsb.lol/v2/lat/52.25/lon/0.25/dist/${target.radiusNm}`);
});

test('filterStatesToBbox keeps only positioned states inside the box (OpenSky row order)', () => {
  const bbox = { lamin: 1, lomin: 103, lamax: 2, lomax: 104 };
  const inside = ['8a04a8', 'CTV523', null, 0, 0, 103.9839, 1.3571, 0, true, 2, 253, null, null, null, '0137', false, 0, 0];
  const outside = ['761234', 'OUT', null, 0, 0, 106.5, 4.5, 9000, false, 200, 90, null, null, null, '1234', false, 0, 0];
  const noPosition = ['abcdef', 'NOPOS', null, 0, 0, null, null, null, false, null, null, null, null, null, null, false, 0, 0];
  const egedge = ['abcde1', 'EDGE', null, 0, 0, 103, 1, 0, false, 1, 0, null, null, null, null, false, 0, 0];
  assert.deepEqual(filterStatesToBbox([inside, outside, noPosition, egedge], bbox), [inside, egedge]);
  // No bbox → rows are untouched; non-arrays are empty.
  assert.equal(filterStatesToBbox([inside, outside], null).length, 2);
  assert.deepEqual(filterStatesToBbox(null, bbox), []);
});

test('coverage labels name the extent (and the box filter when one was requested)', () => {
  const anchorRegion = resolveOpenSkyRegion(q('lat=52.5200&lon=13.4050'));
  assert.equal(
    coverageLabelForTarget(anchorRegion, adsbLolPointTarget(anchorRegion)),
    '250nm regional around 52.5,13.5',
  );
  const bboxRegion = resolveOpenSkyRegion(q('lamin=1&lomin=103&lamax=2&lomax=104'));
  assert.equal(
    coverageLabelForTarget(bboxRegion, adsbLolPointTarget(bboxRegion)),
    '43nm regional around 1.5,103.5, filtered to requested bbox 1,103..2,104',
  );
  assert.equal(coverageLabelForBbox(bboxRegion.bbox), 'requested bbox 1,103..2,104');
});

test('preferRegionalSource is true only on Vercel (where the OpenSky egress stalls)', () => {
  assert.equal(preferRegionalSource({}), false);
  assert.equal(preferRegionalSource({ VERCEL: undefined }), false);
  assert.equal(preferRegionalSource({ VERCEL: '1' }), true);
  // Default argument reads process.env without crashing in any runtime.
  const before = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    assert.equal(preferRegionalSource(), false);
    process.env.VERCEL = '1';
    assert.equal(preferRegionalSource(), true);
  } finally {
    if (before === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = before;
  }
});
