// Keyless location search (gev/src/locations.js::searchAndFlyTo).
//
// A free-text what/who query that the place geocoder cannot resolve falls
// through to the keyless encyclopedic proxy (/api/wiki). When the entity has no
// coordinate ("OpenAI" → Q21708200, every lat/lon null) the query must come
// back as an INFORMATION hit — never null (which the UI turns into "Location not
// found") and never a flight. When a row does carry a coordinate the fly result
// is unchanged. No network and no Cesium viewer: fetch is stubbed and the
// viewer is a spy object (Cesium itself is imported by locations.js, ~1 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchAndFlyTo } from './locations.js';

// GET /api/wiki?q=OpenAI&limit=5 observed on 1 Jan 2027: provider wikidata,
// five rows, every lat/lon null.
const OPENAI_WIKI = {
  query: 'OpenAI',
  provider: 'wikidata',
  attribution: 'Wikidata (CC0 1.0) + Wikipedia (CC BY-SA 4.0)',
  results: [
    {
      id: 'Q21708200',
      title: 'OpenAI',
      description: 'American artificial intelligence research organization',
      url: 'https://www.wikidata.org/wiki/Q21708200',
      lat: null,
      lon: null,
      source: 'wikidata',
    },
    {
      id: 'Q96237091',
      title: 'OpenAI API',
      description: 'various AI APIs, products of OpenAI',
      url: 'https://www.wikidata.org/wiki/Q96237091',
      lat: null,
      lon: null,
      source: 'wikidata',
    },
  ],
};

// Rotterdam-shaped fixture: the same row with a P625 coordinate.
const ROTTERDAM_WIKI = {
  query: 'Rotterdam',
  provider: 'wikidata',
  attribution: 'Wikidata (CC0 1.0) + Wikipedia (CC BY-SA 4.0)',
  results: [
    {
      id: 'Q34370',
      title: 'Rotterdam',
      description: 'city in South Holland, the Netherlands',
      url: 'https://www.wikidata.org/wiki/Q34370',
      lat: 51.92,
      lon: 4.48,
      source: 'wikidata',
    },
  ],
};

const EMPTY_WIKI = {
  query: 'zzzznotathing',
  provider: 'wikidata',
  attribution: 'Wikidata (CC0 1.0) + Wikipedia (CC BY-SA 4.0)',
  results: [],
};

const EMPTY_GEOCODE = { results: [] };

/** A viewer that records every camera flight instead of moving. */
function spyViewer() {
  const flights = [];
  return {
    flights,
    viewer: {
      scene: { globe: { getHeight: () => 0 } },
      camera: {
        flyToBoundingSphere: (sphere, options) => { flights.push({ sphere, options }); },
        lookAt: () => {},
        lookAtTransform: () => {},
      },
    },
  };
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Run searchAndFlyTo with /api/geocode, /api/wiki and /api/overpass stubbed. */
async function runKeylessSearch({ query, geocode = EMPTY_GEOCODE, wiki = EMPTY_WIKI }) {
  const { viewer, flights } = spyViewer();
  const calls = [];
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  // No Google key configured → the keyless branch. setTimeout/clearTimeout are
  // present because resolveBuildingBounds (precise-place path) uses them.
  globalThis.window = { setTimeout, clearTimeout };
  globalThis.fetch = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.startsWith('/api/geocode')) return jsonResponse(geocode);
    if (href.startsWith('/api/wiki')) return jsonResponse(wiki);
    if (href.startsWith('/api/overpass')) return jsonResponse({ elements: [] });
    throw new Error(`unexpected fetch in test: ${href}`);
  };
  try {
    const result = await searchAndFlyTo(viewer, query, { duration: 0.01 });
    return { result, flights, calls };
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
  }
}

function pathnames(calls) {
  return calls.map((href) => new URL(href, 'https://gev.test').pathname);
}

test('keyless search answers a wiki entity with no coordinate (OpenAI) as an info hit and never flies', async () => {
  const { result, flights, calls } = await runKeylessSearch({ query: 'OpenAI', wiki: OPENAI_WIKI });

  assert.equal(flights.length, 0, 'an information hit must not move the camera');
  assert.deepEqual(result, {
    label: 'OpenAI — American artificial intelligence research organization',
    infoOnly: true,
    url: 'https://www.wikidata.org/wiki/Q21708200',
    provider: 'wikidata',
    navigationMode: null,
  });
  // geocode first, then the encyclopedic fallback — no overpass, no other call.
  assert.deepEqual(pathnames(calls), ['/api/geocode', '/api/wiki']);
  assert.match(calls[1], /[?&]q=OpenAI(&|$)/);
});

test('keyless search still flies to a wiki entity that has a coordinate (Rotterdam) — fly result unchanged', async () => {
  const { result, flights } = await runKeylessSearch({ query: 'Rotterdam', wiki: ROTTERDAM_WIKI });

  assert.equal(flights.length, 1, 'a located entity keeps the existing landmark flight');
  assert.deepEqual(result, {
    label: 'Rotterdam — city in South Holland, the Netherlands',
    navigationMode: 'landmark',
    rangeM: 250,
    provider: 'wikidata',
  });
  assert.equal(result.infoOnly, undefined, 'a located entity is a flight, not an info hit');
});

test('keyless search returns null (and does not fly) when both lookups come back empty', async () => {
  const { result, flights, calls } = await runKeylessSearch({ query: 'zzzznotathing', wiki: EMPTY_WIKI });

  assert.equal(result, null);
  assert.equal(flights.length, 0);
  assert.deepEqual(pathnames(calls), ['/api/geocode', '/api/wiki']);
});

test('keyless place hit (geocode) is unchanged and never consults /api/wiki', async () => {
  const { result, flights, calls } = await runKeylessSearch({
    query: 'Rotterdam',
    geocode: {
      provider: 'nominatim',
      results: [{
        lat: 51.92,
        lon: 4.48,
        label: 'Rotterdam, Netherlands',
        types: ['point_of_interest'],
      }],
    },
    wiki: EMPTY_WIKI,
  });

  assert.equal(flights.length, 1);
  assert.equal(result.label, 'Rotterdam, Netherlands');
  assert.equal(result.navigationMode, 'precise-place');
  assert.equal(result.infoOnly, undefined);
  assert.deepEqual(pathnames(calls), ['/api/geocode', '/api/overpass']);
});
