# Data sources, licences and attribution

Every data layer God's Eye View can display comes from a public source and
keeps that source's own licence. **The MIT code licence does not cover this
data.** This file is the project-wide index: it mirrors the in-app
"Data attribution" lightbox (`gev/src/data/dataCredits.js`), whose strings are
kept in step with the entries below. If you add a data source, add it here,
add it to `dataCredits.js`, and add it to the table in
[`ROADMAP.md`](ROADMAP.md#data-sources-public-only).

No API keys are committed to this repository. A source marked "optional key"
degrades honestly when unkeyed (a labelled unavailable state in the UI, never a
silent failure). Proxies live in `gev/vite.config.js` and are served in
production through `server/middleware/gev-api.ts` + `gev/connect-adapter.mjs`.

## Live sources

| Credit key | Layer | Source / upstream | Licence | Required attribution | Key |
|---|---|---|---|---|---|
| Esri on-screen notice (not in `DATA_CREDITS`) | Satellite basemap (default) | Esri World Imagery — `services.arcgisonline.com/…/World_Imagery/MapServer` | Esri terms | Powered by Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community (rendered as the required on-screen notice) | no |
| `opensky` | Civil aircraft, flight tracks | OpenSky Network — `opensky-network.org/api/states/all`, `/tracks/all` via `/api/opensky`, `/api/opensky-track` | OpenSky Network terms (non-commercial) | Flights: OpenSky Network — Schäfer et al., “Bringing Up OpenSky”, IPSN 2014 · opensky-network.org | optional (`OPENSKY_CLIENT_ID`/`OPENSKY_CLIENT_SECRET`) |
| `adsblol` | Military aircraft, aircraft traces, bounded regional flight fallback | adsb.lol — `api.adsb.lol/v2/mil`, `/v2/lat/…`, `adsb.lol/data/traces/…` via `/api/adsblol/mil`, `/api/adsblol/trace` | ODbL 1.0 | adsb.lol (ODbL 1.0) | no |
| `aisstream` | Live vessels, global (AIS) | AISStream.io WebSocket via `/api/ais-live` | AISStream operator terms | AISStream.io; keyless Baltic Sea coverage: Fintraffic Digitraffic (open AIS data, CC BY 4.0) | optional (`AISSTREAM_API_KEY`) |
| `aisstream` (keyless) | Live vessels / tankers, Baltic Sea | Fintraffic Digitraffic — `meri.digitraffic.fi/api/ais/v1/locations` + `/vessels` via `/api/ais-live` | CC BY 4.0 | Fintraffic Digitraffic (open AIS data, CC BY 4.0) | no |
| `celestrak` | Satellites (TLEs) | CelesTrak — `celestrak.org/NORAD/elements/gp.php` via `/api/celestrak` | CelesTrak public TLEs | Satellites (TLEs): CelesTrak (celestrak.org), Dr. T.S. Kelso | no |
| `launch-library-2` | Rocket launches | Launch Library 2 — `ll.thespacedevs.com/2.3.0/launches/` via `/api/launches` | LL2 API terms | Space mission launch, payload & recovery metadata: Launch Library 2 — The Space Devs | no (optional token) |
| `usgs` | Earthquakes | USGS all-day feed — `earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson` (browser-side, no proxy) | U.S. public domain | Earthquakes: Data courtesy of the U.S. Geological Survey | no |
| `overpass` | Road geometry (traffic) | OpenStreetMap via Overpass mirrors (`overpass-api.de`, `lz4.overpass-api.de`, `overpass.kumi.systems`, …) via `POST /api/overpass` | ODbL 1.0 | © OpenStreetMap contributors (ODbL 1.0) | no |
| `overpass` (`/api/route`) | Bicycle / foot / car routing | OpenStreetMap routing (`routing.openstreetmap.de`) via `/api/route` | ODbL 1.0 | © OpenStreetMap contributors (ODbL 1.0) | no |
| `military-installations-osm` | Mapped installation context | OpenStreetMap via Overpass through `/api/military-installations` | ODbL 1.0 | © OpenStreetMap contributors (ODbL 1.0; incomplete mapped context) | no |
| `cockpit-place-osm` | Cockpit place context | OpenStreetMap via Nominatim | ODbL 1.0 | © OpenStreetMap contributors via Nominatim (ODbL 1.0) | no |
| `geocode-osm` | Open search and reverse geocoding (`/api/geocode`, `/api/geocode/reverse`) | Nominatim (primary, `nominatim.openstreetmap.org`) → Photon (`photon.komoot.io`) → Overpass (bias only) | ODbL 1.0 | © OpenStreetMap contributors via Nominatim, Photon and Overpass (ODbL 1.0) | no |
| `wikidata` | Encyclopedic search — entities and coordinates (`/api/wiki`) | Wikidata `wbsearchentities` + `wbgetentities` (P625) | CC0 1.0 | Encyclopedic search (entities & coordinates): Wikidata (CC0 1.0) | no |
| `wikipedia` | Encyclopedic search — article summaries (`/api/wiki`) | Wikipedia `action=opensearch` + REST summary | CC BY-SA 4.0 | Encyclopedic search (articles): Wikipedia (CC BY-SA 4.0) | no |
| `open-meteo` | Cockpit current conditions, weather effects | `api.open-meteo.com` via `/api/regional-brief`, `/api/weather-effects` | CC BY 4.0 | Weather data by Open-Meteo.com (CC BY 4.0) | no |
| `google-news-rss` | Cockpit regional headlines | `news.google.com/rss/search` via `/api/regional-brief` | Google News RSS terms; publisher terms apply | Cockpit regional headlines: Google News RSS (location-matched article links) | no |
| `gdelt` | Cockpit regional headlines | `api.gdeltproject.org/api/v2/doc/doc` via `/api/regional-brief` | GDELT terms; publisher terms apply | Cockpit regional headlines: GDELT Project (location-matched article links) | no |
| `austin-cctv` | CCTV cameras and frames (Austin, TX) | `cctv.austinmobility.io`, `data.austintexas.gov` via `/api/cctv` | City of Austin open data | CCTV cameras & frames: City of Austin, TX — data.austintexas.gov | no |
| `caltrans-cctv` | CCTV cameras and frames (California) | `cwwp2.dot.ca.gov` via `/api/cctv` | Caltrans open data | CCTV cameras & frames (California): Caltrans — cwwp2.dot.ca.gov | no |
| `tfl-cctv` | CCTV cameras and frames (London) | `api.tfl.gov.uk`, `jamcams.tfl.gov.uk` via `/api/cctv` | TfL Open Data; OS data © Crown copyright | Powered by TfL Open Data. Contains OS data © Crown copyright and database rights. | no |
| `google-streetview` | Street View camera fallback | `maps.googleapis.com/maps/api/streetview` via `/api/cctv/frame` | Google Maps Platform terms | Google | optional (`GOOGLE_MAPS_API_KEY`) |
| `gbfs` | Bike-share availability | GBFS operator feeds via `/api/gbfs` | Operator terms | Bikeshare availability: GBFS operator feeds (e.g. Austin BCycle) | no |
| `radio-browser` | Internet-radio station directory | Radio Browser mirrors (`all.api.radio-browser.info`, `de1`/`de2`/`nl1`) via `/api/radio` | Public domain directory; audio delivered by each broadcaster | Internet-radio station directory: Radio Browser | no |
| `reearth-terrain` | Terrain heights | `terrain.reearth.land/heights.json` via `/api/terrain/heights` | Re:Earth / Mapterhorn CC BY 4.0 / EGM2008 (NGA) | Terrain (keyless globe stacks): Re:Earth Terrain / Mapterhorn (CC BY 4.0) / EGM2008 (NGA) | no |
| `firms` | Active fires | NASA FIRMS VIIRS — `firms.modaps.eosdis.nasa.gov/api/area/csv/…` via `/api/firms` | NASA EOSDIS | Active fires: NASA FIRMS — we acknowledge the use of data and/or imagery from NASA's Fire Information for Resource Management System (earthdata.nasa.gov/firms), part of NASA's Earth Observing System Data and Information System (EOSDIS) | **required** (`FIRMS_MAP_KEY`) |
| `tomtom` | Live traffic-flow tiles (conditional credit) | `api.tomtom.com/traffic/map/4/tile/flow/…` via `/api/tomtom` | TomTom terms | Traffic flow data © TomTom | optional (`TOMTOM_API_KEY`) |
| Google 3D Tiles / Cesium ion (not in `DATA_CREDITS`) | Photoreal 3D tile stack (optional) | Google Photorealistic 3D Tiles / Cesium ion | Google / Cesium ion terms | Google 3D Tiles / Cesium ion attribution as required by each provider | optional (`GOOGLE_MAPS_API_KEY`, `CESIUM_ION_TOKEN`) |
| adsbdb (not in `DATA_CREDITS`) | Callsign and aircraft lookup | `api.adsbdb.com/v0/callsign/…`, `/v0/aircraft/…` via `/api/adsbdb` | adsbdb terms | adsbdb.com | no |

## Bundled snapshots

| Credit key | Layer | Source | Licence | Required attribution | Notes |
|---|---|---|---|---|---|
| `datacenters` | Datacenters (local infrastructure layer) | OpenStreetMap contributors | ODbL 1.0 | © OpenStreetMap contributors (ODbL 1.0) | `gev/src/data/local_data/datacenters/README.md`; 4,351 features; contact tags stripped |
| `dams` | Dams | OpenStreetMap contributors + Open Infrastructure Map | ODbL 1.0 | © OpenStreetMap contributors (ODbL 1.0) + Open Infrastructure Map | `gev/src/data/local_data/dams/README.md`; 704 features; contact fields stripped |
| `telegeography` | Submarine cables and landing points | TeleGeography, submarinecablemap.com | **CC BY-NC-SA 3.0 (NonCommercial)** | © TeleGeography — submarinecablemap.com | `gev/src/data/local_data/telegeography_submarine_cables/README.md`; not MIT — remove for commercial use |
| `natural-earth` | Physical region outlines (conditional credit) | Natural Earth 10m vectors | Public domain | Made with Natural Earth (courtesy credit) | `gev/src/data/local_data/natural_earth/README.md` |
| DataSF | Bundled neighborhood polygons (San Francisco) | City & County of San Francisco, DataSF “Analysis Neighborhoods” (`j2bu-swwd`) | PDDL 1.0 | DataSF, City & County of San Francisco | `gev/src/data/local_data/neighborhoods/SOURCE.md` |
| 3D models | Aircraft, ship, helicopter models | Sketchfab creators (see the file) | CC BY 4.0 | Per-model credit in `public/models/README.md` | Not covered by the MIT code licence |

## Rate limits, caching and courtesy rules

The proxies are designed to stay inside each upstream's public limits:

- **Nominatim** — the shared queue in `gev/vite.config.js` allows one request
  per second, shared between `/api/geocode` and the regional brief.
- **OpenSky** — anonymous calls share a per-IP credit budget; the proxy uses a
  short adaptive response cache (~9 s base, stretched as the daily budget
  thins, stale-while-error up to 2 minutes) and only calls `/states/all`
  authenticated when `OPENSKY_CLIENT_ID`/`OPENSKY_CLIENT_SECRET` are set.
- **adsb.lol** — the military feed and the bounded regional fallback share a
  short point cache (~12 s).
- **CelesTrak** — TLE groups are cached in memory and on disk for 6 hours
  (`.gev-cache/` locally, `os.tmpdir()/gev-cache` on Vercel); CelesTrak
  throttles repeated GP downloads per IP, so the proxy prefers cache and stale
  data.
- **Fintraffic Digitraffic** — requires `Accept-Encoding: gzip`; vessel
  positions are cached 20 s fresh / 10 min stale, vessel metadata 6 hours.
- **Overpass** — 7-day disk cache (30 days for boundary queries), 22 s
  upstream timeout, mirror failover.
- **NASA FIRMS** — 5,000 transactions / 10 min per `FIRMS_MAP_KEY`; responses
  are cached and the keyless path never touches upstream.
- **TomTom** — daily tile budget governed by a persistent counter; tile cache
  TTL 120 s; keyless installs never request tiles.
- **Launch Library 2** — 15-minute response cache; optional LL2 token.
- **Radio Browser** — station directory cached 45 minutes (stale 7 days),
  mirror discovery cached 6 hours.
- **GDELT / Google News RSS / Open-Meteo** — proxied per request through the
  regional-brief endpoint.

Production (Vercel/Lambda) redirects every disk cache to
`os.tmpdir()/gev-cache` (`GEV_CACHE_DIR` overrides) so the deployment tree is
never written to.

## Licence summary

- **Code:** MIT — upstream God's Eye View by Bilawal Sidhu (`gev/LICENSE`);
  root `LICENSE` adds a Kytosyn Technologies portion notice (PR #17).
- **Data:** each source keeps its own licence as listed above. ODbL 1.0 data
  requires the OpenStreetMap attribution; CC BY-SA 4.0 (Wikipedia) and CC BY
  4.0 sources require attribution and share-alike where stated; TeleGeography
  cable data is **CC BY-NC-SA 3.0** and may not be used commercially.
- **3D models:** CC BY 4.0, credited per model in `public/models/README.md`.
- **In-app surface:** every credit above is registered into Cesium's
  "Data attribution" lightbox at startup (`registerDataCredits`) or when the
  matching optional capability activates (`registerDynamicCredit`, e.g. TomTom
  flow tiles, Natural Earth outlines).
