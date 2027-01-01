// @ts-nocheck
/**
 * Viewport-region resolution and source targeting for the keyless /api/opensky
 * proxy (card t_e2a2bddc: the live endpoint returned 503 after PR #15).
 *
 * Why this module exists
 * ----------------------
 * The OpenSky proxy used to fetch the worldwide `/states/all` snapshot first
 * and only ever used the adsb.lol regional point API as a fallback anchored on
 * a `lat`/`lon` query pair. Two production facts broke that arrangement:
 *
 *   1. From Vercel's egress OpenSky stalls (measured >4.5 s and killed by the
 *      proxy's bounded timeout on every cold function), while the adsb.lol
 *      point API answers from the same egress in ~0.4 s with real aircraft.
 *   2. Requests without `lat`/`lon` — the bare health probe and the
 *      `lamin`/`lomin`/`lamax`/`lomax` bounding-box form — had no fallback
 *      anchor at all, so a stalled OpenSky primary always ended in the labelled
 *      503 `degraded` payload.
 *
 * This module resolves every request to a region:
 *   - an explicit bounding box (`lamin`/`lomin`/`lamax`/`lomax`) is forwarded
 *     to OpenSky (smaller payload, 1-3 credits instead of 4) and its centre is
 *     the adsb.lol anchor (radius covers the whole box, capped at adsb.lol's
 *     250 nm maximum and filtered back to the box on the way out);
 *   - a `lat`/`lon` view anchor (what the browser sends) uses a 250 nm radius;
 *   - no parameters at all uses the app's home view (Austin, TX — see
 *     `flyToAustin` in gev/src/camera.js) instead of an unbounded worldwide
 *     request, so the regional fallback always has a sensible anchor.
 *
 * Pure functions only — no fetch, no env mutation — so the contract is unit
 * tested in openskyRegion.test.mjs without a server.
 *
 * @module openskyRegion
 */
import { requiredFiniteQueryNumber } from './proxyHttp.js';

/**
 * App default view (camera.js `flyToAustin`: 30.2672, -97.7431). Used as the
 * adsb.lol / OpenSky region when a request carries no viewport hint at all.
 * @type {{lat:number, lon:number}}
 */
export const OPENSKY_DEFAULT_ANCHOR = Object.freeze({ lat: 30.2672, lon: -97.7431 });

/** adsb.lol `/v2/lat/{lat}/lon/{lon}/dist/{dist}` accepts at most 250 nm. */
export const ADSBLOL_MAX_RADIUS_NM = 250;
/** Never ask adsb.lol for a degenerate radius when a bbox is tiny. */
export const ADSBLOL_MIN_RADIUS_NM = 25;

/** Nautical miles per degree of latitude (mean). */
const NM_PER_DEG_LAT = 60.04;

function isValidLatitude(value) {
  return Number.isFinite(value) && value >= -90 && value <= 90;
}

function isValidLongitude(value) {
  return Number.isFinite(value) && value >= -180 && value <= 180;
}

function clampRadiusNm(radiusNm) {
  const rounded = Math.ceil(Number.isFinite(radiusNm) ? radiusNm : ADSBLOL_MAX_RADIUS_NM);
  return Math.max(ADSBLOL_MIN_RADIUS_NM, Math.min(ADSBLOL_MAX_RADIUS_NM, rounded));
}

/** Great-circle-ish distance in nautical miles (equirectangular; plenty here). */
function nmBetween(lat1, lon1, lat2, lon2) {
  const meanLatRad = ((lat1 + lat2) / 2) * (Math.PI / 180);
  const dLatNm = (lat2 - lat1) * NM_PER_DEG_LAT;
  const dLonNm = (lon2 - lon1) * NM_PER_DEG_LAT * Math.cos(meanLatRad);
  return Math.hypot(dLatNm, dLonNm);
}

/**
 * Read + validate an explicit `lamin`/`lomin`/`lamax`/`lomax` bounding box.
 * All four must be finite, in range and ordered (lamin < lamax, lomin < lomax).
 * Antimeridian-crossing boxes (lomin > lomax) are rejected: OpenSky accepts
 * them but adsb.lol's point API has a single centre, so such a request falls
 * back to the lat/lon anchor or the default region instead.
 *
 * @param {URLSearchParams} params
 * @returns {{lamin:number, lomin:number, lamax:number, lomax:number}|null}
 */
export function parseOpenSkyBbox(params) {
  const lamin = requiredFiniteQueryNumber(params, 'lamin');
  const lomin = requiredFiniteQueryNumber(params, 'lomin');
  const lamax = requiredFiniteQueryNumber(params, 'lamax');
  const lomax = requiredFiniteQueryNumber(params, 'lomax');
  if (![lamin, lomin, lamax, lomax].every(Number.isFinite)) return null;
  if (!isValidLatitude(lamin) || !isValidLatitude(lamax)) return null;
  if (!isValidLongitude(lomin) || !isValidLongitude(lomax)) return null;
  if (!(lamin < lamax) || !(lomin < lomax)) return null;
  return { lamin, lomin, lamax, lomax };
}

/**
 * Radius (nm) around a centre that still covers all four bbox corners.
 * @param {number} lat
 * @param {number} lon
 * @param {{lamin:number, lomin:number, lamax:number, lomax:number}} bbox
 * @returns {number} un-clamped nautical miles
 */
export function bboxCoverRadiusNm(lat, lon, bbox) {
  const corners = [
    [bbox.lamin, bbox.lomin],
    [bbox.lamin, bbox.lomax],
    [bbox.lamax, bbox.lomin],
    [bbox.lamax, bbox.lomax],
  ];
  return Math.max(...corners.map(([cornerLat, cornerLon]) => nmBetween(lat, lon, cornerLat, cornerLon)));
}

/**
 * Resolve a request's query parameters to the region the proxy works in.
 *
 * @param {URLSearchParams} params
 * @returns {{anchor:{lat:number, lon:number}, bbox:{lamin:number, lomin:number, lamax:number, lomax:number}|null, radiusNm:number, source:'bbox'|'anchor'|'default'}}
 */
export function resolveOpenSkyRegion(params) {
  const searchParams = params instanceof URLSearchParams ? params : new URLSearchParams(params || '');
  const bbox = parseOpenSkyBbox(searchParams);
  if (bbox) {
    const anchor = { lat: (bbox.lamin + bbox.lamax) / 2, lon: (bbox.lomin + bbox.lomax) / 2 };
    return {
      anchor,
      bbox,
      radiusNm: clampRadiusNm(bboxCoverRadiusNm(anchor.lat, anchor.lon, bbox)),
      source: 'bbox',
    };
  }
  const lat = requiredFiniteQueryNumber(searchParams, 'lat');
  const lon = requiredFiniteQueryNumber(searchParams, 'lon');
  if (isValidLatitude(lat) && isValidLongitude(lon)) {
    return {
      anchor: { lat, lon },
      bbox: null,
      radiusNm: ADSBLOL_MAX_RADIUS_NM,
      source: 'anchor',
    };
  }
  return {
    anchor: { ...OPENSKY_DEFAULT_ANCHOR },
    bbox: null,
    radiusNm: ADSBLOL_MAX_RADIUS_NM,
    source: 'default',
  };
}

/**
 * Build the OpenSky `/states/all` URL for a region: the worldwide form stays
 * `?extended=1`, an explicit bbox is forwarded as `&lamin=..&lomin=..&lamax=..&lomax=..`
 * (OpenSky charges by bbox area: 1-3 credits instead of 4 for a region, and the
 * response is a few KB instead of ~800 KB).
 *
 * @param {{bbox:{lamin:number, lomin:number, lamax:number, lomax:number}|null}} region
 * @returns {string}
 */
export function openSkyStatesUrl(region) {
  const base = 'https://opensky-network.org/api/states/all?extended=1';
  const bbox = region?.bbox;
  if (!bbox) return base;
  const fmt = (value) => Number(value.toFixed(4));
  return `${base}&lamin=${fmt(bbox.lamin)}&lomin=${fmt(bbox.lomin)}&lamax=${fmt(bbox.lamax)}&lomax=${fmt(bbox.lomax)}`;
}

/**
 * adsb.lol point-API target for a region. The anchor is snapped to the 0.25°
 * grid the regional cache keys on; the radius is grown so the snapped centre
 * still covers the requested bbox, then clamped to adsb.lol's 25-250 nm range.
 *
 * @param {{anchor:{lat:number, lon:number}, bbox:object|null, radiusNm:number}} region
 * @returns {{lat:number, lon:number, radiusNm:number, url:string}}
 */
export function adsbLolPointTarget(region) {
  const lat = Math.round(region.anchor.lat * 4) / 4;
  const lon = Math.round(region.anchor.lon * 4) / 4;
  let radiusNm = Number.isFinite(region.radiusNm) ? region.radiusNm : ADSBLOL_MAX_RADIUS_NM;
  if (region.bbox) radiusNm = Math.max(radiusNm, bboxCoverRadiusNm(lat, lon, region.bbox));
  radiusNm = clampRadiusNm(radiusNm);
  return {
    lat,
    lon,
    radiusNm,
    url: `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${radiusNm}`,
  };
}

/**
 * Keep only state rows inside the requested bbox. State rows follow the
 * OpenSky state-vector order: `[5]` longitude, `[6]` latitude (adsb.lol rows
 * are normalised into the same shape by adsbLolFallback.js). Positionless
 * rows cannot satisfy a spatial query and are dropped.
 *
 * @param {Array<Array<any>>} states
 * @param {{lamin:number, lomin:number, lamax:number, lomax:number}|null} bbox
 * @returns {Array<Array<any>>}
 */
export function filterStatesToBbox(states, bbox) {
  if (!Array.isArray(states)) return [];
  if (!bbox) return states;
  return states.filter((state) => {
    const lon = Number(state?.[5]);
    const lat = Number(state?.[6]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    return lat >= bbox.lamin && lat <= bbox.lamax && lon >= bbox.lomin && lon <= bbox.lomax;
  });
}

/** Human-readable extent label for the X-Flight-Coverage header. */
export function coverageLabelForTarget(region, target) {
  const anchor = `${fmtCoord(target.lat)},${fmtCoord(target.lon)}`;
  if (region.bbox) {
    const b = region.bbox;
    return `${target.radiusNm}nm regional around ${anchor}, filtered to requested bbox ${b.lamin},${b.lomin}..${b.lamax},${b.lomax}`;
  }
  return `${target.radiusNm}nm regional around ${anchor}`;
}

/** `X-Flight-Coverage` label when OpenSky answers a bbox-scoped request. */
export function coverageLabelForBbox(bbox) {
  return `requested bbox ${bbox.lamin},${bbox.lomin}..${bbox.lamax},${bbox.lomax}`;
}

function fmtCoord(value) {
  return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '?';
}

/**
 * Whether the regional adsb.lol source should be tried BEFORE OpenSky.
 *
 * On Vercel the OpenSky egress stalls (measured 4.5-11 s on cold functions,
 * every bounded attempt timing out) while adsb.lol answers in ~0.4 s from the
 * same egress, so the regional source is the primary there and OpenSky is the
 * fallback. Everywhere else (dev server, CI runner, CT100) OpenSky answers in
 * 0.3-1.7 s and stays primary so the worldwide snapshot keeps working.
 *
 * @param {Record<string,string|undefined>} [env]
 * @returns {boolean}
 */
export function preferRegionalSource(env = process.env) {
  return Boolean(env && env.VERCEL);
}
