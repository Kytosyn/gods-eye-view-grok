// Unit tests for the keyless encyclopedic-search normalizers and the client
// fallback decision helper (gev/src/data/wikiSearch.js). Pure functions only —
// no network, no Cesium, no server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WIKI_ATTRIBUTION,
  attachWikidataCoordinates,
  attachWikipediaSummaries,
  buildWikidataEntitiesUrl,
  buildWikidataSearchUrl,
  buildWikipediaOpensearchUrl,
  buildWikipediaSummaryUrl,
  extractWikidataCoordinates,
  normalizeWikidataSearch,
  normalizeWikipediaOpensearch,
  normalizeWikipediaSummary,
  pickWikiFlyTarget,
  pickWikiInfoHit,
} from './wikiSearch.js';

// --- request builders ---

test('buildWikidataSearchUrl asks wbsearchentities for English items with the limit', () => {
  const url = new URL(buildWikidataSearchUrl('Eiffel Tower', 3));
  assert.equal(url.origin + url.pathname, 'https://www.wikidata.org/w/api.php');
  assert.equal(url.searchParams.get('action'), 'wbsearchentities');
  assert.equal(url.searchParams.get('search'), 'Eiffel Tower');
  assert.equal(url.searchParams.get('language'), 'en');
  assert.equal(url.searchParams.get('type'), 'item');
  assert.equal(url.searchParams.get('limit'), '3');
  assert.equal(url.searchParams.get('format'), 'json');
});

test('buildWikidataEntitiesUrl batches ids with a pipe and asks for claims only', () => {
  const url = new URL(buildWikidataEntitiesUrl(['Q34370', 'Q2680952']));
  assert.equal(url.searchParams.get('action'), 'wbgetentities');
  assert.equal(url.searchParams.get('ids'), 'Q34370|Q2680952');
  assert.equal(url.searchParams.get('props'), 'claims');
  assert.equal(url.searchParams.get('format'), 'json');
});

test('buildWikipediaOpensearchUrl asks for main-namespace articles', () => {
  const url = new URL(buildWikipediaOpensearchUrl('Rotterdam', 5));
  assert.equal(url.origin + url.pathname, 'https://en.wikipedia.org/w/api.php');
  assert.equal(url.searchParams.get('action'), 'opensearch');
  assert.equal(url.searchParams.get('search'), 'Rotterdam');
  assert.equal(url.searchParams.get('namespace'), '0');
  assert.equal(url.searchParams.get('limit'), '5');
});

test('buildWikipediaSummaryUrl encodes spaces as underscores', () => {
  assert.equal(
    buildWikipediaSummaryUrl('Rotterdam Centraal station'),
    'https://en.wikipedia.org/api/rest_v1/page/summary/Rotterdam_Centraal_station',
  );
});

// --- Wikidata wbsearchentities ---

const WIKIDATA_SEARCH = {
  search: [
    {
      id: 'Q34370',
      title: 'Q34370',
      label: 'Rotterdam',
      description: 'city in South Holland, the Netherlands',
      url: '//www.wikidata.org/wiki/Q34370',
    },
    {
      id: 'Q105619817',
      title: 'Q105619817',
      label: 'RotterdaM',
      description: 'Dutch StarCraft II player and caster',
    },
    // malformed entries must be dropped, not crash the normalizer
    { id: 'P31', label: 'instance of' },
    { id: '', label: 'no id' },
    { id: 'Q34370', label: 'duplicate' },
    null,
  ],
};

test('normalizeWikidataSearch maps items to rows with an absolute wikidata.org url and null coordinates', () => {
  const rows = normalizeWikidataSearch(WIKIDATA_SEARCH, { limit: 5 });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    id: 'Q34370',
    title: 'Rotterdam',
    description: 'city in South Holland, the Netherlands',
    url: 'https://www.wikidata.org/wiki/Q34370',
    lat: null,
    lon: null,
    source: 'wikidata',
  });
  assert.equal(rows[1].id, 'Q105619817');
  assert.equal(rows[1].title, 'RotterdaM');
});

test('normalizeWikidataSearch honours the limit and handles empty/missing payloads', () => {
  assert.equal(normalizeWikidataSearch(WIKIDATA_SEARCH, { limit: 1 }).length, 1);
  assert.deepEqual(normalizeWikidataSearch({ search: [] }), []);
  assert.deepEqual(normalizeWikidataSearch(null), []);
  assert.deepEqual(normalizeWikidataSearch({ error: { code: 'bad' } }), []);
});

test('normalizeWikidataSearch falls back to display.label / id when label is missing', () => {
  const rows = normalizeWikidataSearch({
    search: [{ id: 'Q42', display: { label: { value: 'Douglas Adams' } } }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Douglas Adams');
  assert.equal(rows[0].description, null);
});

// --- P625 coordinates ---

test('extractWikidataCoordinates reads P625 latitude/longitude', () => {
  const entity = {
    claims: {
      P625: [
        { rank: 'normal', mainsnak: { datavalue: { value: { latitude: 51.92, longitude: 4.48, globe: 'Q2' } } } },
      ],
    },
  };
  assert.deepEqual(extractWikidataCoordinates(entity), { lat: 51.92, lon: 4.48 });
});

test('extractWikidataCoordinates prefers a preferred rank and skips deprecated claims', () => {
  const entity = {
    claims: {
      P625: [
        { rank: 'deprecated', mainsnak: { datavalue: { value: { latitude: 1, longitude: 1 } } } },
        { rank: 'normal', mainsnak: { datavalue: { value: { latitude: 10, longitude: 20 } } } },
        { rank: 'preferred', mainsnak: { datavalue: { value: { latitude: 30, longitude: 40 } } } },
      ],
    },
  };
  assert.deepEqual(extractWikidataCoordinates(entity), { lat: 30, lon: 40 });

  // Only deprecated claims → no coordinate.
  assert.equal(extractWikidataCoordinates({
    claims: { P625: [{ rank: 'deprecated', mainsnak: { datavalue: { value: { latitude: 1, longitude: 1 } } } }] },
  }), null);
});

test('extractWikidataCoordinates rejects missing, non-numeric and out-of-range values', () => {
  assert.equal(extractWikidataCoordinates({}), null);
  assert.equal(extractWikidataCoordinates({ claims: {} }), null);
  assert.equal(extractWikidataCoordinates({
    claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: null, longitude: null } } } }] },
  }), null, 'null lat/lon must not become 0,0');
  assert.equal(extractWikidataCoordinates({
    claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: '51.9', longitude: '4.4' } } } }] },
  }), null);
  assert.equal(extractWikidataCoordinates({
    claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: 95, longitude: 4 } } } }] },
  }), null);
  assert.equal(extractWikidataCoordinates({
    claims: { P625: [{ mainsnak: { datavalue: { value: { latitude: 51, longitude: 200 } } } }] },
  }), null);
});

test('attachWikidataCoordinates merges P625 into matching rows and keeps info hits without a coordinate', () => {
  const rows = normalizeWikidataSearch(WIKIDATA_SEARCH, { limit: 5 });
  const merged = attachWikidataCoordinates(rows, {
    entities: {
      Q34370: {
        claims: {
          P625: [{ rank: 'normal', mainsnak: { datavalue: { value: { latitude: 51.92, longitude: 4.48 } } } }],
        },
      },
      Q105619817: { claims: {} },
    },
  });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].lat, 51.92);
  assert.equal(merged[0].lon, 4.48);
  assert.equal(merged[1].lat, null);
  assert.equal(merged[1].lon, null);
  assert.equal(merged[1].title, 'RotterdaM');
  // an id missing from the entities payload stays a coord-less info hit
  const partial = attachWikidataCoordinates(rows, { entities: {} });
  assert.equal(partial[0].lat, null);
  assert.equal(partial[0].id, 'Q34370');
  assert.deepEqual(attachWikidataCoordinates(null, {}), []);
});

// --- Wikipedia opensearch + REST summary (secondary source) ---

const OPENSEARCH = [
  'Rotterdam',
  ['Rotterdam', 'Rotterdam Centraal station', ''],
  ['', '', ''],
  [
    'https://en.wikipedia.org/wiki/Rotterdam',
    'https://en.wikipedia.org/wiki/Rotterdam_Centraal_station',
    'https://en.wikipedia.org/wiki/',
  ],
];

test('normalizeWikipediaOpensearch maps positional payloads to rows', () => {
  const rows = normalizeWikipediaOpensearch(OPENSEARCH, { limit: 5 });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    id: 'enwiki:Rotterdam',
    title: 'Rotterdam',
    description: null,
    url: 'https://en.wikipedia.org/wiki/Rotterdam',
    lat: null,
    lon: null,
    source: 'wikipedia',
  });
  assert.equal(rows[1].id, 'enwiki:Rotterdam_Centraal_station');
  assert.equal(rows[1].url, 'https://en.wikipedia.org/wiki/Rotterdam_Centraal_station');
});

test('normalizeWikipediaOpensearch handles empty, malformed and non-array payloads', () => {
  assert.deepEqual(normalizeWikipediaOpensearch(['x', [], [], []]), []);
  assert.deepEqual(normalizeWikipediaOpensearch({}), []);
  assert.deepEqual(normalizeWikipediaOpensearch(null), []);
  assert.deepEqual(normalizeWikipediaOpensearch(['x', 'not-an-array']), []);
});

test('normalizeWikipediaSummary extracts description, url and coordinates', () => {
  const summary = normalizeWikipediaSummary({
    title: 'Rotterdam',
    description: 'City in South Holland, Netherlands',
    coordinates: { lat: 51.92, lon: 4.48 },
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Rotterdam' } },
  });
  assert.deepEqual(summary, {
    title: 'Rotterdam',
    description: 'City in South Holland, Netherlands',
    url: 'https://en.wikipedia.org/wiki/Rotterdam',
    lat: 51.92,
    lon: 4.48,
  });
  // an article without coordinates is still a valid summary
  const noCoords = normalizeWikipediaSummary({ title: 'Algebra', description: 'Branch of mathematics' });
  assert.equal(noCoords.lat, null);
  assert.equal(noCoords.lon, null);
  assert.equal(normalizeWikipediaSummary(null), null);
  assert.equal(normalizeWikipediaSummary([]), null);
  // out-of-range coordinates are dropped, not flown to
  const bad = normalizeWikipediaSummary({ title: 'X', coordinates: { lat: 999, lon: 4 } });
  assert.equal(bad.lat, null);
});

test('attachWikipediaSummaries merges coordinates and descriptions by title', () => {
  const rows = normalizeWikipediaOpensearch(OPENSEARCH, { limit: 5 });
  const merged = attachWikipediaSummaries(rows, new Map([
    ['Rotterdam', {
      title: 'Rotterdam',
      description: 'City in South Holland, Netherlands',
      url: 'https://en.wikipedia.org/wiki/Rotterdam',
      lat: 51.92,
      lon: 4.48,
    }],
  ]));
  assert.equal(merged[0].lat, 51.92);
  assert.equal(merged[0].lon, 4.48);
  assert.equal(merged[0].description, 'City in South Holland, Netherlands');
  assert.equal(merged[1].lat, null, 'rows without a summary stay coord-less info hits');
  assert.deepEqual(attachWikipediaSummaries(null, new Map()), []);
});

// --- client fallback decision helper ---

test('pickWikiFlyTarget returns the first located result labelled "<title> — <description>"', () => {
  const target = pickWikiFlyTarget([
    { id: 'Q1', title: 'Info only', description: 'no coordinate here', lat: null, lon: null },
    { id: 'Q34370', title: 'Rotterdam', description: 'city in South Holland, the Netherlands', lat: 51.92, lon: 4.48 },
  ]);
  assert.deepEqual(target, {
    lat: 51.92,
    lon: 4.48,
    title: 'Rotterdam',
    description: 'city in South Holland, the Netherlands',
    label: 'Rotterdam — city in South Holland, the Netherlands',
  });
});

test('pickWikiFlyTarget drops a missing description from the label', () => {
  const target = pickWikiFlyTarget([{ title: 'Rotterdam', description: null, lat: 51.92, lon: 4.48 }]);
  assert.equal(target.label, 'Rotterdam');
  assert.equal(target.description, '');
});

test('pickWikiFlyTarget rejects null/NaN/string/out-of-range coordinates and empty input', () => {
  assert.equal(pickWikiFlyTarget(null), null);
  assert.equal(pickWikiFlyTarget([]), null);
  assert.equal(pickWikiFlyTarget([{ title: 'Null coords', lat: null, lon: null }]), null);
  assert.equal(pickWikiFlyTarget([{ title: 'Zero-ish', lat: null, lon: 4.48 }]), null, 'null lat must not become 0');
  assert.equal(pickWikiFlyTarget([{ title: 'Strings', lat: '51.9', lon: '4.48' }]), null);
  assert.equal(pickWikiFlyTarget([{ title: 'NaN', lat: Number.NaN, lon: 4.48 }]), null);
  assert.equal(pickWikiFlyTarget([{ title: 'Range', lat: 91, lon: 4.48 }]), null);
  assert.equal(pickWikiFlyTarget([{ title: 'Range', lat: 51.9, lon: 181 }]), null);
  assert.equal(pickWikiFlyTarget([{ title: '   ', lat: 51.9, lon: 4.48 }]), null);
});

test('WIKI_ATTRIBUTION names both upstream licences', () => {
  assert.match(WIKI_ATTRIBUTION, /Wikidata.*CC0/);
  assert.match(WIKI_ATTRIBUTION, /Wikipedia.*CC BY-SA 4\.0/);
});

// --- information hits (entities with no coordinate) ---

test('pickWikiInfoHit answers an all-null-coordinate entity (OpenAI) with its url', () => {
  // Row shape observed from GET /api/wiki?q=OpenAI&limit=5 on 1 Jan 2027:
  // provider wikidata, five rows, every lat/lon null.
  const info = pickWikiInfoHit([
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
  ]);
  assert.deepEqual(info, {
    title: 'OpenAI',
    description: 'American artificial intelligence research organization',
    url: 'https://www.wikidata.org/wiki/Q21708200',
    source: 'wikidata',
  });
});

test('pickWikiInfoHit prefers the first titled row, drops a missing description and refuses non-http urls', () => {
  const info = pickWikiInfoHit([
    { title: '   ', description: 'no title', url: 'https://example.test/skip', source: 'wikidata' },
    null,
    { title: 'Algebra', description: null, url: 'javascript:alert(1)', source: 'wikipedia' },
    { title: 'Later entity', description: 'never reached', url: 'https://example.test/later', source: 'wikidata' },
  ]);
  assert.deepEqual(info, {
    title: 'Algebra',
    description: '',
    url: null,
    source: 'wikipedia',
  });
  assert.deepEqual(pickWikiInfoHit([{ title: 'No url', description: 'x' }]), {
    title: 'No url',
    description: 'x',
    url: null,
    source: null,
  });
});

test('pickWikiInfoHit returns null for empty or title-less input', () => {
  assert.equal(pickWikiInfoHit(null), null);
  assert.equal(pickWikiInfoHit([]), null);
  assert.equal(pickWikiInfoHit([{}, { description: 'only a description' }, 'not-a-row']), null);
});
