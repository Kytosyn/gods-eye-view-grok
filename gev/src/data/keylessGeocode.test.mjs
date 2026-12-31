// Unit tests for the keyless public geocoder normalizers (Stage 2).
// Pure functions only — no network. The proxy in gev/vite.config.js does I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEOCODE_ATTRIBUTION,
  mapNominatimTypes,
  mapOverpassTags,
  mapPhotonTypes,
  normalizeNominatimReverse,
  normalizeNominatimSearch,
  normalizeOverpassSearch,
  normalizePhotonReverse,
  normalizePhotonSearch,
} from './keylessGeocode.js';

// --- Nominatim search → Google-geocode shape ---

test('mapNominatimTypes maps OSM place kinds to the Google vocabulary the app keys off', () => {
  assert.deepEqual(mapNominatimTypes('place', 'country'), ['country']);
  assert.deepEqual(mapNominatimTypes('boundary', 'administrative', 'state'), ['administrative_area_level_1']);
  assert.deepEqual(mapNominatimTypes('place', 'city'), ['locality']);
  assert.deepEqual(mapNominatimTypes('place', 'suburb'), ['sublocality']);
  assert.deepEqual(mapNominatimTypes('highway', 'primary'), ['route']);
  assert.deepEqual(mapNominatimTypes('leisure', 'park'), ['park']);
  assert.deepEqual(mapNominatimTypes('natural', 'peak'), ['natural_feature']);
  assert.deepEqual(mapNominatimTypes('amenity', 'restaurant'), ['establishment']);
  // category-level fallbacks when the type is unknown
  assert.deepEqual(mapNominatimTypes('highway', 'weird'), ['route']);
  assert.deepEqual(mapNominatimTypes('place', 'weird'), ['locality']);
});

test('normalizeNominatimSearch maps a Tokyo result, viewport and attribution', () => {
  const payload = [
    {
      lat: '35.6768601',
      lon: '139.7638947',
      display_name: 'Tokyo, Japan',
      name: 'Tokyo',
      category: 'boundary',
      type: 'administrative',
      addresstype: 'state',
      place_rank: 8,
      importance: 0.9,
      osm_type: 'relation',
      osm_id: 1543125,
      boundingbox: ['35.5', '35.9', '139.5', '139.9'],
    },
  ];
  const rows = normalizeNominatimSearch(payload);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.lat, 35.6768601);
  assert.equal(r.lon, 139.7638947);
  assert.equal(r.label, 'Tokyo, Japan');
  assert.equal(r.primaryName, 'Tokyo');
  assert.deepEqual(r.types, ['administrative_area_level_1']);
  assert.equal(r.provider, 'nominatim');
  assert.equal(r.attribution, GEOCODE_ATTRIBUTION);
  assert.equal(r.osmType, 'relation');
  assert.equal(r.osmId, 1543125);
  assert.deepEqual(r.viewport, {
    southwest: { lat: 35.5, lng: 139.5 },
    northeast: { lat: 35.9, lng: 139.9 },
  });
});

test('normalizeNominatimSearch skips rows without coordinates and honours limit', () => {
  const row = (name) => ({ lat: '1', lon: '2', display_name: name, name });
  const rows = normalizeNominatimSearch(
    [row('a'), { lat: 'nope', lon: '2', name: 'bad' }, { lon: '2', name: 'missing-lat' }, row('b'), row('c')],
    { limit: 2 },
  );
  assert.deepEqual(rows.map((r) => r.primaryName), ['a', 'b']);
  assert.deepEqual(normalizeNominatimSearch(null), []);
  assert.deepEqual(normalizeNominatimSearch({ error: 'x' }), []);
});

test('normalizeNominatimSearch rejects an inverted bounding box instead of inventing one', () => {
  const rows = normalizeNominatimSearch([
    { lat: '1', lon: '2', name: 'X', boundingbox: ['40', '10', '20', '30'] },
  ]);
  assert.equal(rows[0].viewport, null);
});

// --- Photon fallback ---

test('mapPhotonTypes covers type, osm_key/osm_value and city-only features', () => {
  assert.deepEqual(mapPhotonTypes({ type: 'country' }), ['country']);
  assert.deepEqual(mapPhotonTypes({ type: 'state' }), ['administrative_area_level_1']);
  assert.deepEqual(mapPhotonTypes({ type: 'city' }), ['locality']);
  assert.deepEqual(mapPhotonTypes({ type: 'street' }), ['route']);
  assert.deepEqual(mapPhotonTypes({ osm_key: 'place', osm_value: 'state' }), ['administrative_area_level_1']);
  assert.deepEqual(mapPhotonTypes({ osm_key: 'place', osm_value: 'town' }), ['locality']);
  assert.deepEqual(mapPhotonTypes({ osm_key: 'highway', osm_value: 'residential' }), ['route']);
  assert.deepEqual(mapPhotonTypes({ osm_key: 'leisure', osm_value: 'park' }), ['park']);
  assert.deepEqual(mapPhotonTypes({ osm_key: 'natural', osm_value: 'peak' }), ['natural_feature']);
  assert.deepEqual(mapPhotonTypes({ osm_key: 'amenity', osm_value: 'cafe' }), ['establishment']);
});

test('normalizePhotonSearch maps features, labels and extent viewport', () => {
  const payload = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [139.7, 35.65] },
        properties: {
          name: 'Shibuya',
          city: 'Tokyo',
          state: 'Tokyo',
          country: 'Japan',
          osm_key: 'place',
          osm_value: 'suburb',
          extent: [139.5, 35.9, 139.95, 35.5],
        },
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: ['x', 'y'] },
        properties: { name: 'broken' },
      },
    ],
  };
  const rows = normalizePhotonSearch(payload);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.lat, 35.65);
  assert.equal(r.lon, 139.7);
  assert.equal(r.primaryName, 'Shibuya');
  assert.equal(r.label, 'Shibuya, Tokyo, Tokyo, Japan');
  assert.deepEqual(r.types, ['sublocality']);
  assert.equal(r.provider, 'photon');
  assert.deepEqual(r.viewport, {
    southwest: { lat: 35.5, lng: 139.5 },
    northeast: { lat: 35.9, lng: 139.95 },
  });
  assert.deepEqual(normalizePhotonSearch({}), []);
});

// --- Overpass fallback ---

test('mapOverpassTags maps place, boundary admin levels and feature tags', () => {
  assert.deepEqual(mapOverpassTags({ place: 'country' }), ['country']);
  assert.deepEqual(mapOverpassTags({ place: 'city' }), ['locality']);
  assert.deepEqual(mapOverpassTags({ boundary: 'administrative', admin_level: '2' }), ['country']);
  assert.deepEqual(mapOverpassTags({ boundary: 'administrative', admin_level: '4' }), ['administrative_area_level_1']);
  assert.deepEqual(mapOverpassTags({ boundary: 'administrative', admin_level: '6' }), ['administrative_area_level_2']);
  assert.deepEqual(mapOverpassTags({ boundary: 'administrative', admin_level: '8' }), ['locality']);
  assert.deepEqual(mapOverpassTags({ highway: 'primary' }), ['route']);
  assert.deepEqual(mapOverpassTags({ leisure: 'park' }), ['park']);
  assert.deepEqual(mapOverpassTags({ natural: 'peak' }), ['natural_feature']);
  assert.deepEqual(mapOverpassTags({ tourism: 'zoo' }), ['zoo']);
  assert.deepEqual(mapOverpassTags({}), ['establishment']);
});

test('normalizeOverpassSearch keeps named elements (node lat/lon or centre) and skips unnamed', () => {
  const payload = {
    elements: [
      {
        type: 'node',
        id: 1,
        lat: 35.68,
        lon: 139.76,
        tags: { name: 'Shibuya', place: 'suburb', 'addr.city': 'Tokyo', 'addr.country': 'Japan' },
      },
      { type: 'way', id: 2, center: { lat: 48.858, lon: 2.294 }, tags: { name: 'Eiffel Tower', tourism: 'attraction' } },
      { type: 'node', id: 3, lat: 10, lon: 10, tags: {} },
      { type: 'node', id: 4, lat: 'oops', lon: 10, tags: { name: 'bad coords' } },
    ],
  };
  const rows = normalizeOverpassSearch(payload);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].primaryName, 'Shibuya');
  assert.equal(rows[0].label, 'Shibuya, Tokyo, Japan');
  assert.deepEqual(rows[0].types, ['sublocality']);
  assert.equal(rows[0].provider, 'overpass');
  assert.equal(rows[1].lat, 48.858);
  assert.equal(rows[1].label, 'Eiffel Tower');
  assert.equal(rows[1].osmId, 2);
  assert.deepEqual(normalizeOverpassSearch({ elements: null }), []);
});

// --- Reverse geocoding ---

test('normalizeNominatimReverse maps the address block', () => {
  const r = normalizeNominatimReverse({
    lat: '30.2747',
    lon: '-97.7403',
    display_name: 'Austin, Travis County, Texas, United States',
    name: 'Austin',
    category: 'place',
    type: 'city',
    address: {
      road: 'Congress Avenue',
      neighbourhood: '',
      city: 'Austin',
      county: 'Travis County',
      state: 'Texas',
      postcode: '78701',
      country: 'United States',
      country_code: 'us',
    },
  });
  assert.equal(r.lat, 30.2747);
  assert.equal(r.lon, -97.7403);
  assert.equal(r.label, 'Austin, Travis County, Texas, United States');
  assert.equal(r.name, 'Austin');
  assert.equal(r.address.city, 'Austin');
  assert.equal(r.address.county, 'Travis County');
  assert.equal(r.address.state, 'Texas');
  assert.equal(r.address.neighbourhood, null);
  assert.equal(r.address.countryCode, 'US');
  assert.equal(r.provider, 'nominatim');
  assert.equal(r.attribution, GEOCODE_ATTRIBUTION);
});

test('normalizeNominatimReverse returns null for missing coordinates or an error payload', () => {
  assert.equal(normalizeNominatimReverse({ error: 'Unable to geocode' }), null);
  assert.equal(normalizeNominatimReverse(null), null);
  assert.equal(normalizeNominatimReverse({ address: {} }), null);
});

test('normalizePhotonReverse maps a feature and falls back to the queried point', () => {
  const r = normalizePhotonReverse({
    features: [
      {
        geometry: { coordinates: [-97.74, 30.27] },
        properties: {
          name: 'Capitol',
          street: 'Congress Avenue',
          housenumber: '1100',
          postcode: '78701',
          city: 'Austin',
          state: 'Texas',
          country: 'United States',
          countrycode: 'us',
          osm_key: 'building',
          osm_value: 'yes',
        },
      },
    ],
  });
  assert.equal(r.lat, 30.27);
  assert.equal(r.provider, 'photon');
  assert.equal(r.label, 'Capitol, Congress Avenue, 1100, 78701, Austin, Texas, United States');
  assert.equal(r.address.road, 'Congress Avenue');
  assert.equal(r.address.houseNumber, '1100');
  assert.equal(r.address.countryCode, 'US');

  const noCoords = normalizePhotonReverse(
    { features: [{ properties: { name: 'Somewhere', city: 'Austin' } }] },
    { lat: 30.27, lon: -97.74 },
  );
  assert.equal(noCoords.lat, 30.27);
  assert.equal(noCoords.lon, -97.74);

  assert.equal(normalizePhotonReverse({ features: [] }, { lat: 1, lon: 2 }), null);
  assert.equal(normalizePhotonReverse({ features: [{}] }), null);
});
