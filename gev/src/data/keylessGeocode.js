// @ts-nocheck
/**
 * Normalizers for the keyless public geocoder (`/api/geocode`,
 * `/api/geocode/reverse`).
 *
 * Sources (all keyless, public OSM-derived data):
 *   - OpenStreetMap Nominatim  (ODbL 1.0) — primary
 *   - Photon (komoot)          (ODbL 1.0) — fallback
 *   - Overpass API (OSM)       (ODbL 1.0) — bounded view fallback
 *
 * The proxy does the network I/O; everything here is pure so the mapping can
 * be unit-tested without a network. Results are shaped like the Google
 * Geocoding payload the rest of the app already consumes:
 *   { lat, lon, label, primaryName, types, viewport: { southwest:{lat,lng},
 *     northeast:{lat,lng} } | null }
 * `types` uses the Google vocabulary (`country`, `administrative_area_level_1`,
 * `locality`, `route`, `park`, ...) because `geocodeNavigationMode`,
 * `placeFramingViewport` and `scopeFromTypes` key off those names.
 *
 * @module keylessGeocode
 */

import { OUTBOUND_USER_AGENT } from './outboundIdentity.js';

export const GEOCODE_ATTRIBUTION = '© OpenStreetMap contributors (ODbL 1.0)';
// Single outbound identity (outboundIdentity.js): Kytosyn repo UA, no duplicate literal.
export const GEOCODE_USER_AGENT = OUTBOUND_USER_AGENT;

export const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
export const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
export const PHOTON_SEARCH_URL = 'https://photon.komoot.io/api/';
export const PHOTON_REVERSE_URL = 'https://photon.komoot.io/reverse';

/** Collapse whitespace/control chars and cap length; null when empty. */
function cleanText(value, maxLength = 240) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : null;
}

function finiteOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Build the app's {southwest,northeast} viewport from a [south,north,west,east] box. */
function viewportFromBoundingBox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null;
  const [south, north, west, east] = bbox.map(Number);
  if (![south, north, west, east].every(Number.isFinite)) return null;
  if (south > north || west > east) return null;
  return {
    southwest: { lat: south, lng: west },
    northeast: { lat: north, lng: east },
  };
}

/**
 * Map an OpenStreetMap place to the Google-geocode `types` vocabulary.
 * @param {string} category Nominatim `category` (e.g. "place", "boundary", "highway").
 * @param {string} type Nominatim `type` (e.g. "city", "administrative", "park").
 * @param {string} [addresstype] Nominatim jsonv2 `addresstype` — finer-grained when present.
 * @returns {string[]}
 */
export function mapNominatimTypes(category, type, addresstype) {
  const cat = String(category || '').toLowerCase();
  const kind = String(addresstype || type || '').toLowerCase();
  switch (kind) {
    case 'country':
      return ['country'];
    case 'state':
    case 'province':
    case 'region':
    case 'territory':
      return ['administrative_area_level_1'];
    case 'county':
    case 'district':
    case 'county_district':
      return ['administrative_area_level_2'];
    case 'city':
    case 'town':
    case 'village':
    case 'hamlet':
    case 'municipality':
      return ['locality'];
    case 'suburb':
    case 'neighbourhood':
    case 'quarter':
    case 'city_district':
    case 'borough':
    case 'suburb_district':
      return ['sublocality'];
    case 'postcode':
    case 'postal_code':
      return ['postal_code'];
    case 'road':
    case 'residential':
    case 'living_street':
    case 'pedestrian':
    case 'primary':
    case 'secondary':
    case 'tertiary':
    case 'unclassified':
    case 'service':
    case 'track':
    case 'footway':
    case 'path':
    case 'cycleway':
    case 'motorway':
    case 'trunk':
    case 'street':
      return ['route'];
    case 'park':
    case 'garden':
    case 'nature_reserve':
    case 'protected_area':
    case 'playground':
    case 'recreation_ground':
    case 'forest':
      return ['park'];
    case 'aerodrome':
    case 'airport':
    case 'terminal':
    case 'helipad':
      return ['airport'];
    case 'university':
    case 'college':
    case 'school':
      return ['university'];
    case 'stadium':
    case 'sports_centre':
    case 'pitch':
      return ['stadium'];
    case 'peak':
    case 'mountain_range':
    case 'volcano':
    case 'water':
    case 'bay':
    case 'beach':
    case 'wood':
    case 'desert':
    case 'valley':
    case 'island':
    case 'islet':
    case 'sea':
    case 'ocean':
    case 'glacier':
    case 'river':
    case 'lake':
      return ['natural_feature'];
    case 'shopping_mall':
      return ['shopping_mall'];
    case 'cemetery':
      return ['cemetery'];
    case 'zoo':
      return ['zoo'];
    case 'theme_park':
      return ['amusement_park'];
    case 'campus':
      return ['campus'];
    default:
      break;
  }
  if (cat === 'natural' || cat === 'waterway' || cat === 'water') return ['natural_feature'];
  if (cat === 'highway') return ['route'];
  if (cat === 'aeroway') return ['airport'];
  if (cat === 'leisure' && /park|garden|playground|nature_reserve|recreation/.test(kind)) return ['park'];
  if (cat === 'place') return ['locality'];
  return ['establishment'];
}

/**
 * Normalize a Nominatim `/search?format=jsonv2` response.
 * @param {any} payload Raw parsed JSON (array of results).
 * @param {{limit?: number}} [options]
 * @returns {Array<Object>}
 */
export function normalizeNominatimSearch(payload, { limit = 5 } = {}) {
  const list = Array.isArray(payload) ? payload : [];
  const results = [];
  for (const item of list) {
    const lat = Number(item?.lat);
    const lon = Number(item?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const label = cleanText(item.display_name) || cleanText(item.name);
    results.push({
      lat,
      lon,
      label,
      primaryName: cleanText(item.name),
      types: mapNominatimTypes(item.category, item.type, item.addresstype),
      category: cleanText(item.category, 40),
      type: cleanText(item.type, 60),
      placeRank: finiteOrNull(item.place_rank),
      importance: finiteOrNull(item.importance),
      osmType: cleanText(item.osm_type, 12),
      osmId: item.osm_id ?? null,
      viewport: viewportFromBoundingBox(item.boundingbox),
      provider: 'nominatim',
      attribution: GEOCODE_ATTRIBUTION,
    });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Map a Photon feature's properties to the Google-geocode `types` vocabulary.
 * @param {Object} props Photon `properties`.
 * @returns {string[]}
 */
export function mapPhotonTypes(props = {}) {
  const key = String(props.osm_key || '').toLowerCase();
  const value = String(props.osm_value || '').toLowerCase();
  const type = String(props.type || '').toLowerCase();
  switch (type) {
    case 'country':
      return ['country'];
    case 'state':
      return ['administrative_area_level_1'];
    case 'county':
      return ['administrative_area_level_2'];
    case 'city':
    case 'locality':
      return ['locality'];
    case 'district':
      return ['sublocality'];
    case 'street':
      return ['route'];
    case 'house':
    case 'other':
    default:
      break;
  }
  if (key === 'place') {
    if (value === 'country') return ['country'];
    if (['state', 'province', 'region'].includes(value)) return ['administrative_area_level_1'];
    if (['county', 'district'].includes(value)) return ['administrative_area_level_2'];
    if (['city', 'town', 'village', 'hamlet', 'municipality'].includes(value)) return ['locality'];
    if (['suburb', 'neighbourhood', 'quarter', 'city_district', 'borough'].includes(value)) return ['sublocality'];
    if (value === 'postcode') return ['postal_code'];
  }
  if (key === 'highway') return ['route'];
  if (key === 'aeroway') return ['airport'];
  if (key === 'leisure' && /park|garden|playground|nature_reserve|recreation/.test(value)) return ['park'];
  if (key === 'natural' || key === 'waterway' || key === 'water') return ['natural_feature'];
  if (props.city && !props.street && !props.name) return ['locality'];
  return ['establishment'];
}

/**
 * Normalize a Photon `/api` GeoJSON FeatureCollection response.
 * @param {any} payload Raw parsed JSON.
 * @param {{limit?: number}} [options]
 * @returns {Array<Object>}
 */
export function normalizePhotonSearch(payload, { limit = 5 } = {}) {
  const features = Array.isArray(payload?.features) ? payload.features : [];
  const results = [];
  for (const feature of features) {
    const coords = feature?.geometry?.coordinates;
    const lon = Number(coords?.[0]);
    const lat = Number(coords?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const props = feature?.properties || {};
    const name = cleanText(props.name);
    const parts = [
      name,
      cleanText(props.street) && cleanText(props.street) !== name ? cleanText(props.street) : null,
      cleanText(props.locality),
      cleanText(props.city) && cleanText(props.city) !== name ? cleanText(props.city) : null,
      cleanText(props.state),
      cleanText(props.country),
    ].filter(Boolean);
    const label = parts.length ? parts.join(', ') : null;
    // Photon `extent` is [minLon, maxLat, maxLon, minLat] → [west, north, east, south].
    const extent = Array.isArray(props.extent) ? props.extent.map(Number) : null;
    const viewport = extent && extent.length === 4 && extent.every(Number.isFinite)
      ? {
        southwest: { lat: Math.min(extent[1], extent[3]), lng: Math.min(extent[0], extent[2]) },
        northeast: { lat: Math.max(extent[1], extent[3]), lng: Math.max(extent[0], extent[2]) },
      }
      : null;
    results.push({
      lat,
      lon,
      label,
      primaryName: name,
      types: mapPhotonTypes(props),
      category: cleanText(props.osm_key, 40),
      type: cleanText(props.osm_value, 60),
      placeRank: null,
      importance: null,
      osmType: cleanText(props.osm_type, 12),
      osmId: props.osm_id ?? null,
      viewport,
      provider: 'photon',
      attribution: GEOCODE_ATTRIBUTION,
    });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Map Overpass element tags to the Google-geocode `types` vocabulary.
 * @param {Object} tags OSM tags.
 * @returns {string[]}
 */
export function mapOverpassTags(tags = {}) {
  const place = String(tags.place || '').toLowerCase();
  if (place) {
    if (place === 'country') return ['country'];
    if (['state', 'province', 'region'].includes(place)) return ['administrative_area_level_1'];
    if (['county', 'district'].includes(place)) return ['administrative_area_level_2'];
    if (['city', 'town', 'village', 'hamlet', 'municipality'].includes(place)) return ['locality'];
    if (['suburb', 'neighbourhood', 'quarter', 'city_district', 'borough'].includes(place)) return ['sublocality'];
  }
  if (String(tags.boundary || '').toLowerCase() === 'administrative') {
    const level = Number(tags.admin_level);
    if (level === 2) return ['country'];
    if (level === 3 || level === 4) return ['administrative_area_level_1'];
    if (level === 5 || level === 6) return ['administrative_area_level_2'];
    if (level === 8) return ['locality'];
    return ['administrative_area_level_2'];
  }
  if (tags.highway) return ['route'];
  if (tags.aeroway) return ['airport'];
  if (tags.leisure && /park|garden|playground|nature_reserve|recreation/.test(String(tags.leisure))) return ['park'];
  if (tags.natural || tags.waterway) return ['natural_feature'];
  if (tags.tourism === 'zoo') return ['zoo'];
  return ['establishment'];
}

/**
 * Normalize an Overpass `/interpreter` JSON response (`out center`) into
 * geocode results.
 * @param {any} payload Raw parsed JSON.
 * @param {{limit?: number}} [options]
 * @returns {Array<Object>}
 */
export function normalizeOverpassSearch(payload, { limit = 5 } = {}) {
  const elements = Array.isArray(payload?.elements) ? payload.elements : [];
  const results = [];
  for (const element of elements) {
    const lat = Number(element?.lat ?? element?.center?.lat);
    const lon = Number(element?.lon ?? element?.center?.lon);
    const tags = element?.tags || {};
    const name = cleanText(tags.name);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !name) continue;
    const locality = cleanText(tags['addr.city'] || tags['addr.town'] || tags['addr.village']);
    const region = cleanText(tags['addr.state'] || tags['addr.county']);
    const country = cleanText(tags['addr.country']);
    const label = [name, locality, region, country].filter(Boolean).join(', ') || name;
    results.push({
      lat,
      lon,
      label,
      primaryName: name,
      types: mapOverpassTags(tags),
      category: cleanText(element.type, 20),
      type: cleanText(tags.place || tags.tourism || tags.leisure || tags.highway || tags.aeroway || tags.natural, 60),
      placeRank: null,
      importance: null,
      osmType: cleanText(element.type, 12),
      osmId: element.id ?? null,
      viewport: null,
      provider: 'overpass',
      attribution: GEOCODE_ATTRIBUTION,
    });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Normalize a Nominatim `/reverse?format=jsonv2` response into the app's
 * reverse-geocode shape.
 * @param {any} payload Raw parsed JSON.
 * @returns {Object|null}
 */
export function normalizeNominatimReverse(payload) {
  if (!payload || typeof payload !== 'object' || payload.error) return null;
  const lat = Number(payload.lat);
  const lon = Number(payload.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const a = payload.address || {};
  return {
    lat,
    lon,
    label: cleanText(payload.display_name),
    name: cleanText(payload.name),
    address: {
      houseNumber: cleanText(a.house_number, 40),
      road: cleanText(a.road),
      neighbourhood: cleanText(a.neighbourhood || a.suburb || a.quarter || a.city_district),
      city: cleanText(a.city || a.town || a.village || a.municipality),
      county: cleanText(a.county),
      state: cleanText(a.state || a.province || a.region),
      postcode: cleanText(a.postcode, 24),
      country: cleanText(a.country),
      countryCode: a.country_code ? String(a.country_code).toUpperCase() : null,
    },
    category: cleanText(payload.category, 40),
    type: cleanText(payload.type, 60),
    provider: 'nominatim',
    attribution: GEOCODE_ATTRIBUTION,
  };
}

/**
 * Normalize a Photon `/reverse` GeoJSON FeatureCollection response.
 * @param {any} payload Raw parsed JSON.
 * @param {{lat?: number, lon?: number}} [fallbackPoint] Coordinates echoed when the feature has none.
 * @returns {Object|null}
 */
export function normalizePhotonReverse(payload, fallbackPoint = {}) {
  const feature = Array.isArray(payload?.features) ? payload.features[0] : null;
  if (!feature) return null;
  const coords = feature?.geometry?.coordinates;
  const lon = Number.isFinite(Number(coords?.[0])) ? Number(coords[0]) : Number(fallbackPoint.lon);
  const lat = Number.isFinite(Number(coords?.[1])) ? Number(coords[1]) : Number(fallbackPoint.lat);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const p = feature.properties || {};
  const parts = [
    cleanText(p.name),
    cleanText(p.street) && cleanText(p.street) !== cleanText(p.name) ? cleanText(p.street) : null,
    cleanText(p.housenumber) && cleanText(p.street) ? cleanText(p.housenumber) : null,
    cleanText(p.postcode),
    cleanText(p.city || p.locality),
    cleanText(p.state),
    cleanText(p.country),
  ].filter(Boolean);
  return {
    lat,
    lon,
    label: parts.join(', ') || null,
    name: cleanText(p.name),
    address: {
      houseNumber: cleanText(p.housenumber, 40),
      road: cleanText(p.street),
      neighbourhood: cleanText(p.district || p.locality),
      city: cleanText(p.city || p.locality),
      county: cleanText(p.county),
      state: cleanText(p.state),
      postcode: cleanText(p.postcode, 24),
      country: cleanText(p.country),
      countryCode: p.countrycode ? String(p.countrycode).toUpperCase() : null,
    },
    category: cleanText(p.osm_key, 40),
    type: cleanText(p.osm_value, 60),
    provider: 'photon',
    attribution: GEOCODE_ATTRIBUTION,
  };
}
