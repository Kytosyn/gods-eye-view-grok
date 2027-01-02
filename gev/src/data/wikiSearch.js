// @ts-nocheck
/**
 * Keyless public encyclopedic search — pure request builders + response
 * normalizers for GET /api/wiki (Wikidata + Wikipedia).
 *
 * Two public, no-sign-up sources:
 *   - Wikidata: `wbsearchentities` (language en, type=item) finds entities,
 *     `wbgetentities` (props=claims) supplies the P625 coordinate. CC0 1.0.
 *   - Wikipedia: `action=opensearch` finds article titles + short descriptions,
 *     the REST summary endpoint supplies the coordinate. CC BY-SA 4.0.
 *
 * Kept free of fetch/HTTP so unit tests can import them without a server
 * (wikiSearch.test.mjs). The proxy that calls these lives in wikiProxy.js.
 *
 * Result row shape (shared by both sources):
 *   { id, title, description, url, lat, lon, source }
 * `lat`/`lon` are `null` for entities without a usable coordinate — they are
 * still returned as information hits (what/who the query is about).
 *
 * @module wikiSearch
 */

export const WIKI_ATTRIBUTION = 'Wikidata (CC0 1.0) + Wikipedia (CC BY-SA 4.0)';

export const WIKIDATA_API_URL = 'https://www.wikidata.org/w/api.php';
export const WIKIPEDIA_API_URL = 'https://en.wikipedia.org/w/api.php';
export const WIKIPEDIA_SUMMARY_URL = 'https://en.wikipedia.org/api/rest_v1/page/summary/';

export const WIKI_MAX_QUERY_LENGTH = 160;
export const WIKI_MAX_RESULTS = 10;

const WIKIDATA_ITEM_ID = /^Q\d+$/;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 300;

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, maxLength);
}

/** Only JSON numbers count: Number(null) is 0, which would fake a coordinate. */
function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
}

function coordinateInRange(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon)
    && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/** Build the Wikidata entity-search URL (wbsearchentities, English, items). */
export function buildWikidataSearchUrl(query, limit) {
  const params = new URLSearchParams({
    action: 'wbsearchentities',
    search: String(query),
    language: 'en',
    uselang: 'en',
    type: 'item',
    limit: String(limit),
    format: 'json',
  });
  return `${WIKIDATA_API_URL}?${params}`;
}

/** Build the Wikidata claims URL (wbgetentities, props=claims) for item ids. */
export function buildWikidataEntitiesUrl(ids) {
  const params = new URLSearchParams({
    action: 'wbgetentities',
    ids: (Array.isArray(ids) ? ids : [ids]).filter(Boolean).join('|'),
    props: 'claims',
    format: 'json',
  });
  return `${WIKIDATA_API_URL}?${params}`;
}

/** Build the Wikipedia opensearch URL (article titles + short descriptions). */
export function buildWikipediaOpensearchUrl(query, limit) {
  const params = new URLSearchParams({
    action: 'opensearch',
    search: String(query),
    limit: String(limit),
    namespace: '0',
    redirects: 'resolve',
    format: 'json',
  });
  return `${WIKIPEDIA_API_URL}?${params}`;
}

/** Build the Wikipedia REST summary URL for one article title. */
export function buildWikipediaSummaryUrl(title) {
  return `${WIKIPEDIA_SUMMARY_URL}${encodeURIComponent(String(title).replace(/ /g, '_'))}`;
}

/**
 * Wikidata `wbsearchentities` payload → info rows (no coordinates yet).
 * `search[]` entries carry the id, English label and description; `url` is the
 * public item page derived from the id (the payload's `url` is protocol-relative).
 */
export function normalizeWikidataSearch(payload, { limit = 5 } = {}) {
  const entries = Array.isArray(payload?.search) ? payload.search : [];
  const rows = [];
  const seen = new Set();
  for (const entry of entries) {
    if (rows.length >= limit) break;
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!WIKIDATA_ITEM_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const title = cleanText(entry?.label, MAX_TITLE_LENGTH)
      || cleanText(entry?.display?.label?.value, MAX_TITLE_LENGTH)
      || cleanText(entry?.title, MAX_TITLE_LENGTH)
      || id;
    const description = cleanText(entry?.description, MAX_DESCRIPTION_LENGTH)
      || cleanText(entry?.display?.description?.value, MAX_DESCRIPTION_LENGTH);
    rows.push({
      id,
      title,
      description,
      url: `https://www.wikidata.org/wiki/${id}`,
      lat: null,
      lon: null,
      source: 'wikidata',
    });
  }
  return rows;
}

/**
 * Coordinate from a Wikidata entity's P625 claim (location coordinate).
 * Prefers a `preferred` rank, skips `deprecated`, and ignores values that are
 * missing, non-numeric or out of range (WGS84 lat -90..90, lon -180..180).
 */
export function extractWikidataCoordinates(entity) {
  const claims = entity?.claims;
  const p625 = Array.isArray(claims?.P625) ? claims.P625 : [];
  let fallback = null;
  for (const claim of p625) {
    if (claim?.rank === 'deprecated') continue;
    const value = claim?.mainsnak?.datavalue?.value;
    if (!value || typeof value !== 'object') continue;
    const lat = finiteNumber(value.latitude);
    const lon = finiteNumber(value.longitude);
    if (!coordinateInRange(lat, lon)) continue;
    if (claim.rank === 'preferred') return { lat, lon };
    if (!fallback) fallback = { lat, lon };
  }
  return fallback;
}

/**
 * Merge `wbgetentities` (props=claims) coordinates into search rows by id.
 * A missing entity or a claim-less item keeps `lat: null, lon: null`.
 */
export function attachWikidataCoordinates(rows, entitiesPayload) {
  if (!Array.isArray(rows)) return [];
  const entities = entitiesPayload?.entities && typeof entitiesPayload.entities === 'object'
    ? entitiesPayload.entities
    : {};
  return rows.map((row) => {
    const coords = extractWikidataCoordinates(entities[row.id]);
    if (!coords) return { ...row, lat: null, lon: null };
    return { ...row, lat: coords.lat, lon: coords.lon };
  });
}

/**
 * Wikipedia `action=opensearch` payload → info rows (no coordinates yet).
 * The payload is the positional array [query, titles[], descriptions[], urls[]].
 */
export function normalizeWikipediaOpensearch(payload, { limit = 5 } = {}) {
  if (!Array.isArray(payload) || !Array.isArray(payload[1])) return [];
  const titles = payload[1];
  const descriptions = Array.isArray(payload[2]) ? payload[2] : [];
  const urls = Array.isArray(payload[3]) ? payload[3] : [];
  const rows = [];
  const seen = new Set();
  for (let i = 0; i < titles.length && rows.length < limit; i += 1) {
    const title = cleanText(titles[i], MAX_TITLE_LENGTH);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    const description = cleanText(descriptions[i], MAX_DESCRIPTION_LENGTH);
    const rawUrl = typeof urls[i] === 'string' ? urls[i] : '';
    const url = /^https?:\/\//.test(rawUrl)
      ? rawUrl
      : `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    rows.push({
      id: `enwiki:${title.replace(/ /g, '_')}`,
      title,
      description,
      url,
      lat: null,
      lon: null,
      source: 'wikipedia',
    });
  }
  return rows;
}

/**
 * Wikipedia REST summary payload → { title, description, url, lat, lon }.
 * Returns null when the payload is not an object; coordinates may be null
 * (many articles carry no coordinate).
 */
export function normalizeWikipediaSummary(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const title = cleanText(payload.title, MAX_TITLE_LENGTH);
  if (!title) return null;
  const lat = finiteNumber(payload.coordinates?.lat);
  const lon = finiteNumber(payload.coordinates?.lon);
  const hasCoords = coordinateInRange(lat, lon);
  const rawUrl = payload.content_urls?.desktop?.page;
  return {
    title,
    description: cleanText(payload.description, MAX_DESCRIPTION_LENGTH),
    url: /^https?:\/\//.test(String(rawUrl || '')) ? rawUrl : null,
    lat: hasCoords ? lat : null,
    lon: hasCoords ? lon : null,
  };
}

/**
 * Merge REST summary fields into opensearch rows (keyed by title). The summary
 * adds coordinates and, for articles opensearch left blank, a description.
 */
export function attachWikipediaSummaries(rows, summaries = new Map()) {
  if (!Array.isArray(rows)) return [];
  const lookup = summaries instanceof Map
    ? summaries
    : new Map(Object.entries(summaries && typeof summaries === 'object' ? summaries : {}));
  return rows.map((row) => {
    const summary = lookup.get(row.title);
    if (!summary) return { ...row, lat: null, lon: null };
    return {
      ...row,
      description: row.description || summary.description || null,
      url: row.url || summary.url || null,
      lat: typeof summary.lat === 'number' ? summary.lat : null,
      lon: typeof summary.lon === 'number' ? summary.lon : null,
    };
  });
}

/**
 * Client decision helper: first result that carries a usable coordinate, as
 * the fly-to target. `label` is "<entity title> — <description>" (or just the
 * title when the entity has no description). Returns null when no row has a
 * finite in-range lat/lon. Pure — unit-tested without Cesium.
 *
 * @param {Array<{title?:string, description?:string|null, lat?:number|null, lon?:number|null}>} results
 * @returns {{lat:number, lon:number, title:string, description:string, label:string}|null}
 */
export function pickWikiFlyTarget(results) {
  if (!Array.isArray(results)) return null;
  for (const row of results) {
    if (!row || typeof row !== 'object') continue;
    const lat = finiteNumber(row.lat);
    const lon = finiteNumber(row.lon);
    if (!coordinateInRange(lat, lon)) continue;
    const title = cleanText(row.title, MAX_TITLE_LENGTH);
    if (!title) continue;
    const description = cleanText(row.description, MAX_DESCRIPTION_LENGTH) || '';
    return {
      lat,
      lon,
      title,
      description,
      label: description ? `${title} — ${description}` : title,
    };
  }
  return null;
}

/**
 * Client decision helper: first result that carries a title, as an
 * INFORMATION hit — the answer to a what/who query whose entity has no
 * coordinate ("OpenAI" → Q21708200, lat/lon null). Coordinates are ignored on
 * purpose: pickWikiFlyTarget owns the fly-to decision, this owns the answer.
 * `url` is kept only when it is an http(s) link (it is handed to the UI to
 * open), `description` is '' when the row has none. Returns null when no row
 * has a usable title. Pure — unit-tested without Cesium.
 *
 * @param {Array<{title?:string, description?:string|null, url?:string|null, source?:string|null}>} results
 * @returns {{title:string, description:string, url:string|null, source:string|null}|null}
 */
export function pickWikiInfoHit(results) {
  if (!Array.isArray(results)) return null;
  for (const row of results) {
    if (!row || typeof row !== 'object') continue;
    const title = cleanText(row.title, MAX_TITLE_LENGTH);
    if (!title) continue;
    const description = cleanText(row.description, MAX_DESCRIPTION_LENGTH) || '';
    const rawUrl = typeof row.url === 'string' ? row.url.trim() : '';
    return {
      title,
      description,
      url: /^https?:\/\//i.test(rawUrl) ? rawUrl : null,
      source: cleanText(row.source, 40),
    };
  }
  return null;
}
