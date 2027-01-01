# God's Eye View — Roadmap to Production-Ready

Last updated: 2027-01-01 08:16 SGT · Owner: gods-eye-view-grok (Others group, KS-5-B Hermes)

## Mandate (Eddy)

A light rebuild of the popular open-source "God's Eye View" project: an
open-source-intelligence globe with open community, open search across public
web information, satellite view, public aircraft tracking, and tanker/ship
tracking. Public data sources only. Repo: `Kytosyn/gods-eye-view-grok` (public).

Upstream: God's Eye View by Bilawal Sidhu, MIT (`gev/LICENSE`).

## Status snapshot — merged `main` at `2777016` (1 Jan 2027, 08:16 SGT)

Merged on `main` (PRs #1–#7):

- **Stages 1–3 shipped** — keyless MVP (PR #1), Stage 2 tests + CI (PR #1),
  Vercel-ready deploy build (PR #2), keyless `/api/geocode` HTTP contract tests
  (PR #3).
- **CoS review cycle 1** — Grok App Builder chrome stripped from build and repo
  (PR #4); deterministic deploy-artifact gate wired into CI after build (PR #5).
- **Security** — `@tanstack/react-start` bumped to 1.168.61 for CVE-2026-102989
  (PR #6).
- **CoS review cycle 2** — keyless encyclopedic search `/api/wiki` over Wikidata
  + Wikipedia, with search fallback (PR #7).

Open against `main` at snapshot time (awaiting review/merge, not yet on `main`):

- PR #8 — globe-smoke fails on any console error or grok.com/`__grok` request.
- PR #9 — per-client rate limits for the remaining keyless `/api/*` proxies.
- PR #10 — single Kytosyn outbound User-Agent/Referer for keyless proxies.
- PR #11 — CelesTrak cold-instance fallback (bundled TLE snapshot, throttle
  backoff, edge `Cache-Control`).
- PR #12 — auth de-platform: neutral, fail-closed auth scaffold.
- PR #13 — baseline security response headers on every app response + CI
  assertion (CoS review cycle 4).

**Deployment.** The Vercel project `kytosyns-projects/gods-eye-view-grok`
exists; the production deployment of `main` `2777016` completed (Vercel commit
status `success`, 2026-12-31T23:57:58Z) and answers at
https://gods-eye-view-grok.vercel.app. Probed 1 Jan 2027 ~08:10 SGT:

| Request to the production URL | Result |
|---|---|
| `GET /` | 200 `text/html`, title "God's Eye View" |
| `GET /manifest.webmanifest` | 200 `application/manifest+json`, name "God's Eye View" |
| `GET /api/geocode?q=Tokyo` | 200, provider `nominatim`, "Tokyo, Japan" |
| `GET /api/wiki?q=Rotterdam` | 200, provider `wikidata`, Q34370 Rotterdam |
| `GET /api/ais-live` | 200 vessel rows (Digitraffic open AIS, Baltic Sea, keyless) |
| `GET /api/firms` | 200 `{error:"no_key", keyRequired:true}` (honest keyless state) |
| `GET /api/adsblol/mil` | 200 aircraft rows |
| `GET /api/celestrak/stations` | 200 TLE text |
| `GET /api/opensky` | 502 `{"error":"OpenSky proxy error"}` on three probes at this time (upstream from the deployment; `/api/adsblol/mil` is 200) |

### Evidence (fresh checkout of `main` `2777016`, CI order)

| Check | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | clean (0 errors, 0 warnings) |
| `npm run build` | pass — emits `.vercel/output` (Nitro `vercel` preset) |
| `npm run check:deploy` | 14/14 pass |
| `npm test` | **pass — 330 tests, 326 pass, 0 fail, 4 skipped** |
| CI `verify` on `2777016` | success (GitHub Actions run 53058612582, `push`, 2026-12-31T23:56Z) |

The 4 skips are the og-skill doc tests, which skip on any clone (they expect the
App Builder sandbox's `.grok/skills/og`). `npm test` ran after `npm run build`
(the order CI uses), so the two `scripts/built-chrome.test.mjs` tests run rather
than skip. On a clean clone with no `.vercel/output`, the same suite reports
330 tests / 324 pass / 0 fail / 6 skipped.

## What the repo is today

- **Host shell**: TanStack Start + React (`src/`), one route (`/`) that mounts
  `src/components/gods-eye-view.tsx`, which injects `gev/shell.html` into
  `#gev-mount` and boots `gev/src/main.js`.
- **Globe app**: `gev/` (189 tracked files, ~119k lines JS/CSS/HTML) — CesiumJS
  renderer, HUD/cockpit, 200+ data/policy modules, bundled local GeoJSON
  (natural earth, dams, datacenters, submarine cables, SF neighborhoods).
- **Data proxies**: 26 `/api/*` mounts defined once in `gev/vite.config.js`.
  Dev serves them through Vite middleware; the production build serves the same
  Connect handlers through `server/middleware/gev-api.ts` +
  `gev/connect-adapter.mjs` (Nitro `vercel` preset).
- **Assets**: Cesium static bundle copied from `node_modules/cesium` to
  `public/cesium` at build (gitignored); 3D models in `public/models` with
  attribution in `public/models/README.md`; `public/og.jpg` share card.
- **CI**: `.github/workflows/ci.yml` (`verify`, GitHub Actions) runs Node 22:
  `npm ci` → typecheck → lint → build → `npm run check:deploy` → `npm test`, on
  `main` pushes and every pull request.
- **Deployment**: `vercel.json` pins `framework: null`, `installCommand: npm ci`,
  `buildCommand: npm run build`; Vercel project
  `kytosyns-projects/gods-eye-view-grok`; production at
  https://gods-eye-view-grok.vercel.app.

### Data sources (public only)

| Layer | Source | Key needed |
|---|---|---|
| Satellite basemap (default) | Esri World Imagery | no |
| Photoreal / Bing stack | Google 3D Tiles, Cesium ion | yes (`GOOGLE_MAPS_API_KEY`, `CESIUM_ION_TOKEN`) |
| Aircraft (civil) | OpenSky Network (anon fallback) + adsb.lol regional fallback (ODbL) | no (OAuth optional) |
| Military aircraft | adsb.lol | no |
| Satellites / TLEs | CelesTrak | no |
| Earthquakes | USGS all-day feed | no |
| Roads / traffic flow | Overpass (OSM, ODbL) + TomTom flow tiles | no / yes (`TOMTOM_API_KEY`) |
| Rocket launches | Launch Library 2 | no (token optional) |
| Active fires | NASA FIRMS VIIRS | **yes (`FIRMS_MAP_KEY`)** — keyless reports "KEY REQUIRED" |
| Live vessels / tankers | Fintraffic Digitraffic open AIS (Baltic Sea, keyless) + AISStream WebSocket (global, keyed) | no / yes (`AISSTREAM_API_KEY`) |
| Open search / reverse geocoding | Nominatim (primary) → Photon → Overpass, served by `/api/geocode` | no |
| Encyclopedic search (what/who + where) | Wikidata (CC0 1.0, entities + P625 coordinates) + Wikipedia (CC BY-SA 4.0, opensearch + REST summary), served by `/api/wiki` | no |
| Bike share | GBFS feeds | no |
| CCTV / traffic cameras | public camera feeds + Google Street View fallback | no / yes (Google) |
| Radio | Radio Browser | no |
| Terrain heights | Re:Earth point lookup | no |
| Regional brief | Nominatim + Open-Meteo + Google News RSS / GDELT | no |
| Weather effects | Open-Meteo | no |
| Location search (Google keyed) / annotations | Google Geocoding + Places | **yes (`GOOGLE_MAPS_API_KEY`)** — optional, `/api/geocode` covers keyless |
| HUD summary / voice | OpenAI | optional (`OPENAI_API_KEY`) |

Keys are optional everywhere the UI degrades honestly; the in-app "POWER UP"
panel (`/api/setup/*`) is dev-only and loopback-only. No secrets are committed.

## Mandate coverage

One row per mandate pillar. "Keyless" means the pillar works on a clean clone
and on the public deployment with no API key or sign-up. Proofs are the test
files and test/check names that exercise the pillar; `npm test` runs the unit
and HTTP contract tests, `npm run check:deploy` runs in CI after build,
`npm run test:api` / `npm run test:browser` run against a live URL (dev, built
function or the deployment).

| Pillar | Implemented by | Public source | Keyless | Proof (file — test / check name) |
|---|---|---|---|---|
| Open-source-intelligence globe | `src/components/gods-eye-view.tsx` (host mount), `gev/shell.html`, `gev/src/main.js`, `gev/src/mapStackController.js`; production `/api` bridge `server/middleware/gev-api.ts` + `gev/connect-adapter.mjs` | Esri World Imagery + OpenStreetMap fallback, bundled Natural Earth/local GeoJSON, CesiumJS | yes | `scripts/globe-smoke.mjs` — `globe.render.desktop`, `globe.render.mobile` (via `npm run test:browser`); `scripts/built-chrome.test.mjs` — "built function serves the product manifest and a chrome-free SSR head"; `scripts/pwa-chrome-plugin.test.mjs` — "root document links the product manifest and icon" |
| Open community | `gev/shell.html` `#community-btn` (GitHub repo link), `gev/src/data/dataCredits.js` attribution lightbox; product chrome `scripts/pwa-chrome-plugin.mjs` + `server/middleware/pwa-chrome.ts`; gate `scripts/check-deploy-artifact.mjs` | Public GitHub repo, issues and data sources: https://github.com/Kytosyn/gods-eye-view-grok | yes (no account needed) | `scripts/check-deploy-artifact.mjs` — `app_community_link` (via `npm run check:deploy`, CI); `scripts/pwa-chrome-plugin.test.mjs` — "root document links the product manifest and icon" |
| Open search across public web information | `gev/src/data/keylessGeocode.js` + `gev/src/data/geocodeProxy.js` (`/api/geocode`, `/api/geocode/reverse`); `gev/src/data/wikiSearch.js` + `gev/src/data/wikiProxy.js` (`/api/wiki`); client `gev/src/locations.js::searchAndFlyTo` | Nominatim (ODbL 1.0) → Photon → Overpass; Wikidata (CC0 1.0) + Wikipedia (CC BY-SA 4.0) | yes for both endpoints (Google Geocoding optional, only used when `GOOGLE_MAPS_API_KEY` is set) | `gev/src/data/keylessGeocode.test.mjs` — "normalizeNominatimSearch maps a Tokyo result, viewport and attribution"; `gev/src/data/geocodeProxy.test.mjs` — "forward search MISS then HIT inside the TTL serves the cache with X-Geocode-Cache: HIT and no second upstream fetch"; `gev/src/data/wikiSearch.test.mjs` — "normalizeWikidataSearch maps items to rows with an absolute wikidata.org url and null coordinates"; `gev/src/data/wikiProxy.test.mjs` — "GET /api/wiki?q=Rotterdam returns Wikidata rows with the P625 coordinate, attribution and a public item url"; `scripts/api-smoke.mjs` — `api_geocode_keyless_search`, `api_wiki_keyless_search`; `scripts/globe-smoke.mjs` — `search.keyless` |
| Satellite view | `gev/src/mapStackController.js` (Esri World Imagery basemap, OSM fallback); Cesium static bundle via `vite-plugin-cesium` → `public/cesium`; optional photoreal stack `GOOGLE_MAPS_API_KEY` / `CESIUM_ION_TOKEN` | Esri World Imagery (keyless, on-screen Esri attribution), OpenStreetMap fallback; optional Google Photorealistic 3D Tiles + Cesium ion | yes for the satellite basemap; photoreal 3D is keyed | `scripts/globe-smoke.mjs` — `satellite_basemap.desktop`; `scripts/check-deploy-artifact.mjs` — `cesium_main_bundle`, `cesium_workers_nonempty`, `cesium_static_size`; `scripts/api-smoke.mjs` — `cesium_static_assets` |
| Public aircraft tracking | `gev/src/data/flights.js` (OpenSky client, credit governor), `gev/src/data/adsbLolFallback.js`, `gev/src/data/militaryAwareness.js`; proxies `/api/opensky`, `/api/opensky-track`, `/api/adsblol/mil`, `/api/adsblol/trace` in `gev/vite.config.js` | OpenSky Network (anonymous access, OAuth optional) + adsb.lol (ODbL; civil regional fallback and military) | yes | `scripts/api-smoke.mjs` — `api_opensky_aircraft`, `api_adsblol_military`; `scripts/globe-smoke.mjs` — `layer.aircraft` |
| Tanker / ship tracking | `gev/src/data/digitrafficAis.js` (pure normalizers), `gev/src/data/aisLiveVessels.js`, `gev/src/data/aisStreamAdapter.js`, `gev/src/data/aisWatchdog.js`; proxies `/api/ais-live`, `/api/ais-live/track` in `gev/vite.config.js` | Fintraffic Digitraffic open AIS (CC BY 4.0, Baltic Sea) keyless + AISStream WebSocket (global, `AISSTREAM_API_KEY`) | Baltic Sea only keyless; global coverage needs `AISSTREAM_API_KEY` | `gev/src/data/digitrafficAis.test.mjs` — "source label and coverage stay honest about the Baltic-only keyless feed", "vessel labels map AIS numeric ship types, including 80-89 → TANKER"; `scripts/api-smoke.mjs` — `api_ais_live_keyless_vessels`, `api_ais_track`; `scripts/globe-smoke.mjs` — `layer.vessels.api`, `layer.vessels.ui` |

Cross-cutting: every pillar reads public data sources only, and every source
with a licence or attribution requirement is listed in
`gev/src/data/dataCredits.js` (the canonical `docs/DATA_SOURCES.md` index is
still missing — see Current gaps).

## Stages

### Stage 1 — MVP (production feature set, keyless-first) — shipped (PR #1)

Shipped on `main`:

- **Keyless public geocoder** — `gev/src/data/keylessGeocode.js` (pure
  normalizers) + `gev/src/data/geocodeProxy.js` (`createGeocodeProxy()`):
  `GET /api/geocode?q=&lat=&lon=&limit=` (Nominatim → Photon → Overpass,
  in-memory cache, 1 req/s Nominatim slot shared with the regional brief) and
  `GET /api/geocode/reverse?lat=&lon=` (Nominatim → Photon). Wired into
  `locations.js::searchAndFlyTo` (view-biased), `annotationResolver.js::
  geocodePlace` and the voice geocode/reverse helpers in `gevActions.js` — all
  fall back to `/api/geocode` only when no Google key is configured. Added
  `geocode-osm` + updated `aisstream` attribution entries in `dataCredits.js`.
- **Keyless vessel / tanker tracking** — `gev/src/data/digitrafficAis.js` +
  `/api/ais-live` serves Fintraffic Digitraffic open AIS (Baltic Sea, CC BY 4.0,
  no key/sign-up) when `AISSTREAM_API_KEY` is absent, in the same row shape as
  AISStream (names, IMO, destination, numeric ship type → TANKER for 80-89,
  speed/COG/heading, fix time). Cached 20 s fresh / 10 min stale, honest
  `stale`/`down` payloads; `/api/ais-live/track` answers empty keyless. Layer
  `getStats().source` reports "Digitraffic Open AIS (Baltic Sea)" so the layer
  panel reads truthfully.
- **Active fires keyless** — `/api/firms` answers HTTP 200
  `{error:'no_key', keyRequired:true, fires:[]}` instead of 503, so browsers no
  longer log a failed resource load while the UI still shows
  "UNAVAILABLE · NASA FIRMS · LIVE · KEY REQUIRED".
- **Open community entry point** — `#community-btn` in the top action row
  (`gev/shell.html` + `gev/style.css`) links to
  https://github.com/Kytosyn/gods-eye-view-grok.
- **Production console hygiene** — `initKeySetup()` no longer polls the
  dev-only `/api/setup/status` in production builds (that 404 was a console
  error on every production page load).

Acceptance checks:

- Clean clone → `npm install && npm run dev` → globe renders the Esri satellite
  basemap, live aircraft + satellites draw, layer controls work, **zero console
  errors**, desktop and 390×844 mobile.
- **Open search works with no API keys**: location search (and the annotation
  resolver's geocode path) must not hard-fail when `GOOGLE_MAPS_API_KEY` is
  absent.
- **Vessel / tanker tracking (mandate item)** works on the public deployment:
  keyless public AIS feed, or AISStream with an operator-provided key and an
  honest "vessel feed not configured" state in the UI.
- Active fires (NASA FIRMS) either keyed by operator or visibly marked
  unavailable keyless — no silent failure.
- Product chrome is the product's own: no sandbox branding injector, no
  `/__grok/` install page, no App Builder `AGENTS.md`, no `PreviewHostBridge`
  (CoS review cycle 1, card `t_75efc41f`); the manifest is served at
  `/manifest.webmanifest` as "God's Eye View".
- No secrets in the tree; key setup endpoint stays dev-only and loopback-only.

### Stage 2 — Tests — shipped (PR #1)

Shipped on `main`:

- **Unit tests for the Stage 1 data adapters** — `gev/src/data/keylessGeocode.test.mjs`
  (Nominatim/Photon/Overpass search normalizers, Google type mapping, viewport
  bounds, reverse geocoding) and `gev/src/data/digitrafficAis.test.mjs`
  (heading/COG normalisation, metadata indexing, row shape, tanker 80–89
  classification, coverage/source honesty, `vesselLabels.normalizeVesselType`).
- **Globe unit tests wired into `npm test`** — `gev/src/bootCache.test.mjs` and
  `gev/src/bootDebugBar.test.mjs` now run via `node --test 'gev/src/**/*.test.mjs'`.
- **Repo-runnable headless-browser smoke check** — `scripts/globe-smoke.mjs`
  (`npm run test:browser [-- --url <base>] [--out <dir>]`). No `/workspace`
  dependency: Chromium is discovered from `GEV_CHROMIUM_EXECUTABLE` /
  Playwright cache; screenshots + `report.json` land in `artifacts/globe-smoke`.
  13 checks plus a fatal guard: globe render (canvas + pixel stats), satellite
  basemap, desktop + mobile overflow, keyless search "Tokyo" (`/api/geocode`
  200), aircraft layer count, satellites layer count, vessel layer UI +
  `/api/ais-live` payload (keyless Digitraffic), no page errors, no app console
  errors, no failed API requests.
- **Template test hygiene** — the inherited injector tests isolate the
  workspace identity (an empty cwd) instead of inheriting this app's
  `src/lib/og/site.json` + `public/og.jpg`; the og-skill-doc tests skip when
  the sandbox-injected `.grok/skills/og` is absent; `.grok/app-env.json`
  (`VITE_AUTH_ENABLED=false`) is committed (with a `.gitignore` exception) so a
  clean clone resolves sign-in OFF the same way in dev and build.
- **Lint green** — fixed the empty catch block in `src/lib/app-data/client.server.ts`
  and removed a stale eslint-disable directive in `src/lib/auth/use-current-user.ts`.
- **CI** — `.github/workflows/ci.yml`: Node 22, `npm ci` → typecheck → lint →
  build → `check:deploy` → test on `main` pushes and PRs.

Acceptance checks:

- `npm test` green on a clean clone.
- `gev/src/bootCache.test.mjs` and `gev/src/bootDebugBar.test.mjs` are wired
  into `npm test`.
- `npm run typecheck`, `npm run build`, `npm run lint` green.
- New code (geocode proxy, keyless search fallback, vessel layer state) has unit
  tests; at least one repo-runnable browser smoke check that does not require
  `/workspace`.
- CI (GitHub Actions): install → typecheck → test → build on `main` and PRs.

### Stage 3 — Deploy — shipped and live (PRs #2, #5)

**Status: deployed.** Vercel project `kytosyns-projects/gods-eye-view-grok`
exists; production deployment of `main` `2777016` is live at
https://gods-eye-view-grok.vercel.app (see the status snapshot above for the
probe table).

Shipped (PR #2, `bot/t_431f55a7`):

- **Serverless-safe cache root** — `gev/src/data/cacheRoot.js` (+ tests):
  `gevCacheDir()` resolves the disk-cache root for every writer (Overpass,
  CelesTrak, FIRMS, TomTom, terrain heights, Launch Library 2, adsbdb, military
  installations). On Vercel/Lambda (`VERCEL` / `AWS_LAMBDA_FUNCTION_NAME`) it is
  `os.tmpdir()/gev-cache`; `GEV_CACHE_DIR` overrides both; local dev keeps the
  repo-local `.gev-cache/`. No runtime filesystem write targets the deployment
  tree in production.
- **Realtime debug log** — `POST /api/realtime/debug-log` returns 204 without
  touching disk on serverless (unauthenticated write, read-only deployment);
  dev still writes `gev/.gev-logs/realtime-conversations.jsonl`.
- **Production bridge fixes (only visible on the built function)** — running
  the Nitro output (`srvx` + `VERCEL=1`) exposed two defects that dev/preview
  (`vite preview` middleware) never hit:
  - `server/middleware/gev-api.ts` sets `duplex: "half"` on streaming POST
    bodies — without it every `POST /api/*` (Overpass, debug log) returned 500
    `RequestInit: duplex option is required when sending a body`.
  - `gev/connect-adapter.mjs` captures headers passed to
    `res.writeHead(status, headers)` (Node keeps them out of `res.getHeaders()`
    on a socket-less `ServerResponse`); deployed handlers that use `writeHead`
    (OpenSky, CelesTrak, launches, geocode, Overpass, terrain) had been losing
    `Content-Type` / `Cache-Control` / `X-*` headers. 204/205/304 responses now
    send no body.
  - Regression tests: `gev/src/deploy-adapter.test.mjs` (3 tests).
- **`scripts/api-smoke.mjs`** (`npm run test:api [-- --url <base>] [--out <dir>]`)
  — 15 checks: app document + Cesium static assets, OpenSky, adsb.lol,
  CelesTrak (`stations`), launches, Overpass, keyless geocode, keyless
  encyclopedic search (`/api/wiki?q=Rotterdam`, added in CoS review cycle 2),
  keyless Digitraffic vessels + track, FIRMS honest keyless state, TomTom
  status, terrain heights, debug-log POST. Writes
  `artifacts/api-smoke/report.json`.
- **`vercel.json`** — `framework: null`, `installCommand: npm ci`,
  `buildCommand: npm run build` (Nitro writes `.vercel/output`; function
  runtime `nodejs24.x`; `.vercel/output/static/cesium` ~21.6 MiB present).
- **`startup.sh`** — repo-relative (`cd "$(dirname "$0")"`), no `/workspace`.

Deploy-artifact gate (PR #5, `bot/t_c2096f2c`):

- **`scripts/check-deploy-artifact.mjs`** — `npm run check:deploy [-- --out <dir>]`
  (default report dir `artifacts/deploy-artifact`; `VERCEL_OUTPUT_DIR` points it
  at another build output). 14 deterministic assertions on `.vercel/output`,
  with no external network call and no dev server:
  - `config.json` parses; routes carry `{handle:"filesystem"}` and the
    `/(.*)` → `/__server` dest route after it;
  - `static/cesium/Cesium.js`, a non-empty `static/cesium/Workers/`, and
    ≥ 20 MiB under `static/cesium` (~21.6 MiB);
  - `functions/__server.func/index.mjs` is a non-trivial entrypoint with a
    default export;
  - the built function, booted with `srvx --prod --port 0` and `VERCEL=1`
    (static served from `static/`), answers `GET /` → 200 `text/html` with
    `<title>God's Eye View</title>` + `#gev-mount` and serves the
    `#community-btn` GitHub link from the client chunk the document references
    (the GEV shell is client-rendered, so the anchor lives in `/assets/*.js`);
    `GET /api/geocode` (no `q`) → 400 JSON; `POST /api/geocode` → 405 JSON;
    `GET /api/firms` keyless → 200 JSON `keyRequired: true`;
  - after those requests nothing was written to the checkout (`.gev-cache/`,
    `gev/.gev-logs/`) or the deployment tree, and the `VERCEL=1` cache root
    resolves outside the checkout.
  Prints a compact PASS/FAIL list (`[check:deploy] PASS <name> — detail`), exits
  non-zero listing every failed assertion, writes `<out>/report.json`.
- **CI** — `.github/workflows/ci.yml` runs `npm run check:deploy` immediately
  after `npm run build` on `main` pushes and PRs, so a regression in
  `gev/vite.config.js`, `vercel.json` or the Nitro config fails CI instead of
  production.

Acceptance checks:

- Vercel project `gods-eye-view-grok` created in team `kytosyns-projects` (no
  paid add-ons), production + preview URLs recorded in README.
- `/api/*` verified on the deployed Node function: OpenSky, adsb.lol, Overpass,
  CelesTrak, launches respond 200; keyed feeds return honest 503 payloads.
- No runtime filesystem writes in production (Overpass disk cache under
  `.gev-cache/` must be disabled or redirected on Vercel).
- AISStream (long-lived WebSocket) is not viable in a serverless function —
  either poll a keyless AIS source per request or run the vessel relay elsewhere.
- Cesium static assets present in the deployed build.
- `startup.sh` repo-relative or removed once Vercel is the deployment of record.
- `npm run check:deploy` passes on the built `.vercel/output` (CI step after
  `npm run build`).

Residual deploy notes:

- **CelesTrak / Overpass from cold serverless instances.** CelesTrak per-IP
  throttles GP downloads for 2 h ("GP data has not updated since your last
  successful download" → 403) on a cold cache from this host. `overpass-api.de`
  / `lz4` answer 406 to this host and kumi can exceed the proxy's 22 s timeout
  when cold (a warm retry succeeds). PR #11 (open, not yet on `main`) adds a
  CelesTrak bundled TLE snapshot + throttle backoff + edge `Cache-Control`.
- **`/api/opensky` from the deployment** returned 502 on the snapshot probes
  while `/api/adsblol/mil` answered 200; upstream/egress behaviour to watch, an
  optional operator OpenSky credential would relieve anonymous access.
- `gev/vite.config.js` loads CCTV sources from
  `gev/config/cctv_sources.austin.json` by path; the file is not traced into
  the function bundle, so the deployed function falls back to `[]` (graceful)
  unless `CCTV_SOURCES_JSON` is set.
- The optional AISStream key for global AIS coverage remains open with Eddy.

### Stage 4 — Docs — not started

Acceptance checks:

- `README.md`: what it is, mandate, public data sources table, keyless vs
  optional keys, local dev, deploy, licence, attribution, community/feedback
  channel.
- `DATA_SOURCES.md`: machine-readable index of every source with licence and
  attribution, referenced by `gev/src/data/dataCredits.js` today but **missing
  from the repo**; in-app credit lightbox matches it.
- Root `LICENSE` (MIT, upstream God's Eye View — Bilawal Sidhu) plus
  `THIRD-PARTY-NOTICES` covering ODbL/CC BY-NC-SA/CC BY 4.0 data and models
  (`public/models/README.md` already documents the 3D models).
- `docs/ARCHITECTURE.md`: TanStack shell ↔ `gev/` split, proxy wiring in dev vs
  production, build pipeline (Cesium assets, Nitro/Vercel output).

### Stage 5 — Polish — not started

Acceptance checks:

- Mobile 390×844: no horizontal overflow, touch targets usable, HUD legible.
- Keyed-layer states surfaced in the UI (not just in JSON); loading and error
  states honest ("no live vessels — feed not configured").
- Attribution lightbox visible and legible; Esri on-screen notice present.
- Bundle/serving sanity: Cesium server chunk ~11.9 MB raw; lazy loading and
  asset caching checked on the deployed URL.
- Kytosyn design-system pass where product UI overlaps (design system v1.2
  decision: `--kyt-btn--secondary` uses `--kyt-border-control`); the GEV skin
  itself stays its own visual language.

## CoS review-cycle improvements (1 Jan 2027)

### Cycle 1 — chrome strip, geocode HTTP contract tests, deploy-artifact gate

Shipped as PR #3/#4/#5 (all merged): Grok App Builder chrome removed from build
and repo (`t_75efc41f`), the keyless `/api/geocode` proxy extracted into
`gev/src/data/geocodeProxy.js` + `proxyHttp.js` with 14 HTTP contract tests
(`t_06aeccd8`), and `scripts/check-deploy-artifact.mjs` wired into CI after
`npm run build` (`t_c2096f2c`).

### Cycle 2 — keyless public web-info search (`/api/wiki`), PR #7

Mandate gap closed: open search was place-name geocoding only. There is now a
keyless endpoint that resolves a free-text query to public-encyclopedic
information — what/who it is, and where it is.

- **Encyclopedic search endpoint** — `gev/src/data/wikiSearch.js` (pure request
  builders + normalizers) and `gev/src/data/wikiProxy.js` (`createWikiProxy()`),
  registered in `gev/vite.config.js::gevProxyPlugins()` so Vite dev/preview and
  the production Nitro `/api` bridge (`gev/connect-adapter.mjs`) serve it:
  `GET /api/wiki?q=<text>[&limit=1..10]` → `{query, provider, attribution,
  fetchedAt, results: [{id, title, description, url, lat, lon, source}]}`.
  Sources: Wikidata `wbsearchentities` (language en, type=item) →
  `wbgetentities` (props=claims) → coordinate from P625; Wikipedia
  `action=opensearch` + REST summary as the secondary source when Wikidata
  yields nothing. Rows without a finite in-range lat/lon are still returned as
  info hits (lat/lon null). Contract: missing/blank/control-only `q` → 400 JSON
  `{error, results: []}`; non-GET (POST/PUT) → 405 JSON; `limit` clamped to
  1..10 (default 5); `q` truncated to 160 chars; 10-minute in-memory cache
  keyed on lowercased query+limit (`X-Wiki-Cache: HIT|MISS|INFLIGHT`); upstream
  timeout 8 s with byte-capped responses (512 KiB search / 2 MiB claims /
  256 KiB summary); per-client + global rate limit via `makeRateLimiter`
  (60/min, globalMax 240) → 429 + `Retry-After: 10`; every upstream failing →
  503 JSON `{results: []}`; outbound `User-Agent` is the Kytosyn repo identity
  `GEOCODE_USER_AGENT` (`GodsEyeView/0.1 (+https://github.com/Kytosyn/gods-eye-view-grok)`),
  superseded by PR #10 once merged.
- **Client fallback** — `gev/src/locations.js::searchAndFlyTo` calls
  `/api/wiki?q=&limit=5` only when the keyless place geocode returns no hit and
  no Google key is configured. `pickWikiFlyTarget(results)` (pure, in
  `wikiSearch.js`) picks the first result with a finite in-range coordinate and
  labels it `<entity title> — <description>`; the camera flies there with the
  existing landmark framing (`flyToLandmark`, 250 m default range, pitch -25,
  heading 30, buildingHeight 30) and skips the Overpass building lookup.
- **Attribution** — `wikidata` (CC0 1.0) and `wikipedia` (CC BY-SA 4.0) entries
  added to `gev/src/data/dataCredits.js`.
- **Smoke check** — `api_wiki_keyless_search` in `scripts/api-smoke.mjs`
  (`/api/wiki?q=Rotterdam` → 200, ≥1 row, a row with finite lat/lon within
  0.3° of 51.9, 4.48). `test:api` is 15 checks.
- **Tests** — `gev/src/data/wikiSearch.test.mjs` (19 tests) and
  `gev/src/data/wikiProxy.test.mjs` (16 HTTP contract tests over a real
  `node:http` server with a stubbed upstream).

Note: Wikidata answers almost every English query, so the Wikipedia secondary
source is rarely reached live on the running server; its path is covered by the
unit tests. Wikipedia opensearch descriptions are often empty, so the REST
summary supplies them for the top 3 rows.

## Current gaps (as of 2027-01-01 08:16 SGT, main `2777016`)

1. **Docs not written yet (Stage 4).** No `README.md`, no root `LICENSE` (only
   `gev/LICENSE`, MIT upstream), no `docs/DATA_SOURCES.md` (referenced by
   `gev/src/data/dataCredits.js` and code comments), no `THIRD-PARTY-NOTICES`,
   no `docs/ARCHITECTURE.md`. `docs/ROADMAP.md` exists (this file) and CI exists.
   Code comments also cite `docs/pre-ship-audit-2026-07-01.md` and other
   external docs that are not in this repo.
2. **Global vessel coverage is keyed.** Keyless AIS is Baltic Sea only
   (Fintraffic Digitraffic); global tanker/ship tracking needs
   `AISSTREAM_API_KEY` (free sign-up — needs Eddy's OK) or accepting
   Baltic-only keyless coverage.
3. **Optional operator keys are not configured on the deployment** — NASA FIRMS
   (active fires show "KEY REQUIRED" keyless), Google Maps, Cesium ion, TomTom,
   OpenAI. Everything degrades honestly without them.
4. **`/api/opensky` returned 502 from the production deployment** on the
   1 Jan 2027 ~08:10 SGT probes (three attempts) while `/api/adsblol/mil`
   answered 200; needs an upstream/egress look or an optional OpenSky OAuth
   credential.
5. **Live-URL checks are not CI gates.** CI runs typecheck, lint, build,
   `check:deploy` and `npm test`; `npm run test:api` and `npm run test:browser`
   need a running dev server, built function or deployment and are run manually.
6. **Very large single-file sources** (`gev/vite.config.js` 7,912 lines,
   `gev/style.css` 9,750 lines / ~261 KB): maintenance risk for the polish
   stage; no functional blocker today.

## Open decisions for Eddy

- **Global vessel tracking**: the keyless Fintraffic Digitraffic Baltic Sea feed
  is live. Global coverage needs a free AISStream key (sign-up needs Eddy's OK)
  — or accept Baltic-only keyless coverage.
- **Optional operator keys on the deployed site**: Google Maps
  (search/Place/Street View), Cesium ion (Bing photoreal), NASA FIRMS (fires),
  TomTom (traffic tiles), OpenSky OAuth (aircraft) — which, if any, should the
  deployed site carry? They are Vercel project environment variables, no code
  change.
- ~~**Vercel project**: not created yet.~~ **Resolved**: the Vercel project
  `kytosyns-projects/gods-eye-view-grok` exists and `main` `2777016` is deployed
  at https://gods-eye-view-grok.vercel.app (see the status snapshot).
- ~~**Public branding**: keep or remove the Grok App Builder chrome on a public
  Kytosyn deployment?~~ **Resolved** (CoS review cycle 1, card `t_75efc41f`):
  removed — the product ships its own manifest, icons and head chrome.

## History — superseded snapshots (do not read as current state)

Everything below records earlier states of the repo; the current numbers are in
"Status snapshot" and "Current gaps" above.

- **Pre-Stage-2 baseline (Stage 1 checkout, before PR #1)**: `npm test` fail —
  195 tests, 179 pass, 16 fail (sandbox-only `.grok` fixtures); `npm run lint`
  1 pre-existing error + 1 warning; browser render check not run; one console
  error `https://grok.com/grok-app-builder/extensions.js` blocked (the branding
  injector, removed in PR #4).
- **Stage 1 / Stage 2 working notes**: "`git push` to
  `Kytosyn/gods-eye-view-grok` — blocked by the Hermes single-query approval
  guard in this unattended session; commits are local" and "CI workflow has not
  run on GitHub yet (it runs on the first push)." Both superseded: PRs #1–#7
  are merged and CI `verify` runs on GitHub, green on the PRs and on `main`.
- **Stage 2 verification (then branch checkout)**: `npm test` pass — 280 tests,
  278 pass, 0 fail, 2 skipped; `test:browser` 13/13 on dev and built preview.
- **Stage 3 verification (then branch checkout)**: `npm test` pass — 287 tests,
  285 pass, 0 fail, 2 skipped; `check:deploy` 14/14 (negative proof: empty
  `VERCEL_OUTPUT_DIR` → 13 named failures); `test:api` 14/14 on dev and on the
  built function (`srvx`, `VERCEL=1`, cache landing in `os.tmpdir()/gev-cache`);
  `test:browser` 13/13.
- **Cycle 2 verification (PR #7 branch, no `.vercel/output`)**: `npm test` pass
  — 330 tests, 324 pass, 0 fail, 6 skipped; `test:api` 15/15 on the built
  function; `test:api` 14/15 on dev (only `cesium_static_assets` 404 because dev
  does not copy `public/cesium`).
- **Resolved gaps from the earlier gap list**:
  - Gap 1 (formerly "No README, no docs/, no root LICENSE, no CI") — CI
    (`.github/workflows/ci.yml`) and `docs/ROADMAP.md` now exist; README, root
    LICENSE and DATA_SOURCES.md are still open (Current gaps item 1).
  - Gap 2 ("`npm test` fails on a clean clone (16/195)") — fixed in Stage 2;
    a clean clone now reports 330 tests / 324 pass / 0 fail / 6 skipped without
    a build.
  - Gap 3 (keyless search broken) — fixed in Stage 1 (`/api/geocode`).
  - Gap 4 (vessel/tanker tracking dark keyless) — fixed in Stage 1 (Digitraffic
    Baltic Sea keyless; AISStream retained when keyed).
  - Gap 5 (NASA FIRMS dark keyless) — fixed in Stage 1 (200 `no_key` payload).
  - Gap 7 (runtime-write assumptions) — fixed in Stage 3 (serverless cache root,
    debug-log no-op, repo-relative `startup.sh`).
  - Gap 8 (sandbox-harness artefacts committed) — fixed in CoS review cycle 1 /
    PR #4 (chrome stripped; product manifest chrome).
  - Gap 9 (repo-runnable browser QA missing) — fixed in Stage 2
    (`scripts/globe-smoke.mjs`, `npm run test:browser`).
  - Gap 10 (two GEV unit tests not wired into `npm test`) — wired in Stage 2.
- **Old deploy unblock note**: "Vercel → team `kytosyns-projects` → Add New →
  Project → import `Kytosyn/gods-eye-view-grok`" — the project exists now.
- **Old platform-chrome open item** — resolved in CoS review cycle 1 (PR #4).
