# God's Eye View

![God's Eye View — a 3D satellite globe with live aircraft, ships and satellites](public/og.jpg)

God's Eye View is an open-source-intelligence globe in the browser: a CesiumJS
satellite globe with live public aircraft, ships and tankers, satellites,
earthquakes, fires, launches, cameras, radio and open search over public web
information. It is a light rebuild of the open-source God's Eye View project,
built from public data sources only. Live at
<https://gods-eye-view-grok.vercel.app>.

**Mandate:** an open-source-intelligence globe with open community, open search
across public web information, satellite view, public aircraft tracking, and
tanker/ship tracking — public data sources only.

## What you can do

- **Globe** — CesiumJS 3D globe with the Esri World Imagery satellite basemap
  by default; optional photoreal 3D tiles with a Google Maps or Cesium ion key.
- **Aircraft** — civil traffic from the OpenSky Network (anonymous, no key) and
  military aircraft from adsb.lol; callsign/aircraft lookups via adsbdb.
- **Ships and tankers** — multi-source live AIS: Open Waters AIS for the
  viewer's region (bounded, free personal plan; default Singapore) when
  `OPENWATERS_API_TOKEN` is configured, keyless Fintraffic Digitraffic open AIS
  for the **Baltic Sea** always, and optional Pelyr AIS (REST, disabled unless
  `PELYR_ENABLED=1`). Coverage and credits are labelled in the UI. Tankers are
  ship type 80–89.
- **Satellites** — live positions from CelesTrak TLEs (stations, visual, geo,
  GPS, GLONASS, Galileo; 800+ objects).
- **Earthquakes** (USGS), **active fires** (NASA FIRMS VIIRS — key required,
  shown honestly as `KEY REQUIRED` keyless), **rocket launches** (Launch
  Library 2).
- **Roads and traffic** — OpenStreetMap road geometry via Overpass, optional
  TomTom live traffic-flow tiles.
- **CCTV / traffic cameras** (City of Austin, Caltrans, TfL; Google Street View
  fallback with a Google key), **internet radio** (Radio Browser), **bike
  share** (GBFS operator feeds), **terrain** (Re:Earth) and **weather**
  (Open-Meteo).
- **Open search** — `/api/geocode` (keyless: Nominatim → Photon → Overpass) for
  place search and reverse geocoding, and `/api/wiki` (keyless: Wikidata +
  Wikipedia) for "what/who is this, and where" queries. Both fall back
  automatically when no Google Maps key is configured.
- **Regional brief** (Nominatim + Open-Meteo + Google News RSS / GDELT),
  **analyst queries** ("how many flights over Texas?") over the layer data
  already in the browser, and an optional HUD summary / voice path via OpenAI.
- **Data attribution** — an expandable in-app credit lightbox lists every
  third-party source and licence.

The verified layer list lives in [`docs/ROADMAP.md`](docs/ROADMAP.md#data-sources-public-only).

## Data sources and licences

Public data sources only. No API keys are committed to this repository, and no
layer requires a key to render — keyed layers show their honest state instead.

| Layer | Source | Licence / attribution |
|---|---|---|
| Satellite basemap | Esri World Imagery | Esri, Maxar, Earthstar Geographics (in-app credit) |
| Aircraft (civil) | OpenSky Network; adsb.lol regional fallback | OpenSky non-commercial; adsb.lol ODbL 1.0 |
| Military aircraft | adsb.lol | ODbL 1.0 |
| Ships / tankers | Open Waters AIS (viewer region, non-commercial); Fintraffic Digitraffic (Baltic Sea, keyless); Pelyr AIS (disabled by default) | Open Waters AIS free personal terms + Norway NLOD / Finland CC BY 4.0 / volunteer CC0/ODbL; Digitraffic CC BY 4.0; Pelyr Data Licence 2.0 |
| Satellites | CelesTrak (Dr. T.S. Kelso) | CelesTrak public TLEs |
| Earthquakes | USGS | U.S. Geological Survey, public domain |
| Roads / search | OpenStreetMap via Overpass, Nominatim, Photon | © OpenStreetMap contributors, ODbL 1.0 |
| Encyclopedic search | Wikidata; Wikipedia | CC0 1.0; CC BY-SA 4.0 |
| Active fires | NASA FIRMS VIIRS | NASA EOSDIS FIRMS acknowledgement |
| Launches | Launch Library 2 (The Space Devs) | LL2 API terms |
| Traffic flow (optional) | TomTom | © TomTom |
| Bike share | GBFS operator feeds | Operator terms |
| Terrain / weather | Re:Earth / Mapterhorn; Open-Meteo | CC BY 4.0 / CC BY 4.0 |

The full source, licence, attribution and rate-limit list is in
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md); the layer-by-layer table is in
[`docs/ROADMAP.md`](docs/ROADMAP.md#data-sources-public-only). Bundled 3D models
are CC BY 4.0 (see [`public/models/README.md`](public/models/README.md)) and
submarine-cable geometry is CC BY-NC-SA 3.0 (TeleGeography) — the MIT code
licence does not cover third-party data.

## Run it locally

Requires Node.js 22+ (CI runs Node 22) and npm.

```bash
npm ci
npm run dev        # http://localhost:8080
```

Built output (the same `.vercel/output` that Vercel serves):

```bash
npm run build      # no DATABASE_URL needed; emits .vercel/output
npm run preview    # built output on http://127.0.0.1:8081
```

Verified on a clean clone of `main` (1 Jan 2027): `npm ci` installs 496
packages; `npm run dev` answers 200 on `:8080`; `npm run build` succeeds and
`npm run preview` answers 200 on `:8081`. `npm test` is green on a clean clone —
**338 tests, 332 pass, 0 fail, 6 skipped** (the skips are sandbox-only fixtures
and two deploy-artifact tests that need `npm run build` first; after a build it
is 4 skipped and the other two run).

## Optional keys

Every key is optional. Without a key the affected layer degrades honestly (for
example `KEY REQUIRED`, Baltic-only AIS, anon OpenSky) rather than failing
silently. Put keys in `.env` (gitignored) or the deployment's environment.

| Env var | What it unlocks | When unset |
|---|---|---|
| `GOOGLE_MAPS_API_KEY` | Google 3D Tiles / Photoreal, Google Geocoding + Places, Street View camera fallback | Esri basemap; keyless `/api/geocode`; no Street View fallback |
| `CESIUM_ION_TOKEN` | Cesium ion (Bing photoreal) stack | Esri basemap |
| `FIRMS_MAP_KEY` | NASA FIRMS active fires | `KEY REQUIRED` in the layer panel (HTTP 200, no console error) |
| `TOMTOM_API_KEY` | TomTom live traffic-flow tiles | Overpass road geometry only |
| `AISSTREAM_API_KEY` | Global AIS vessels | Keyless Digitraffic AIS, Baltic Sea only, labelled |
| `OPENSKY_CLIENT_ID` + `OPENSKY_CLIENT_SECRET` | Authenticated OpenSky (higher budget) | Anonymous OpenSky with adaptive caching |
| `OPENAI_API_KEY` | HUD summary and voice | HUD summary / voice off, everything else works |
| `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET` | Optional federated sign-in (fail-closed; auth de-platforming is PR #12) | Sign-in off; the app runs as a public site |

The in-app "POWER UP" key setup panel (`/api/setup/*`) is dev-only and
loopback-only; production builds never call it.

## Quality gates

| Command | What it covers |
|---|---|
| `npm run typecheck` | `tsc --noEmit` over the TypeScript host shell |
| `npm run lint` | ESLint over the repo, including `scripts/` |
| `npm test` | Unit tests: `scripts/`, `gev/src/`, and the TypeScript tests (338 tests) |
| `npm run build` | Vite + Nitro production build; version-pins and copies the Cesium bundle |
| `npm run check:deploy` | 18 deterministic assertions on the built `.vercel/output`, including booting the real serverless function |
| `npm run test:api [-- --url <base>]` | 15 served-endpoint checks (app document, Cesium assets, proxies, honest keyless states) |
| `npm run test:browser [-- --url <base>]` | Playwright globe smoke: render, layers, search, mobile layout, no console/page errors, no failed API requests |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `npm ci` →
typecheck → lint → build → `check:deploy` → `npm test` on every pull request.

## Deploy

Production runs on Vercel in the `kytosyns-projects` team:
<https://gods-eye-view-grok.vercel.app>.

- [`vercel.json`](vercel.json) pins `framework: null`, `installCommand: npm ci`
  and `buildCommand: npm run build`, so Vercel consumes the prebuilt Nitro
  output instead of guessing a framework preset, and sets
  `Cache-Control: public, max-age=31536000, immutable` on `/cesium/(.*)`.
- `npm run build` writes `.vercel/output` (Nitro `vercel` preset): static
  assets, the bundled version-pinned Cesium tree under
  `static/cesium/<version>/`, the serverless function
  `functions/__server.func/` serving the app document and `/api/*`, and
  `config.json` with route rules — including the immutable header route for
  `/cesium/<version>/(.*)`.
- No environment variables are required to deploy; no paid add-ons are used.
  On Vercel the proxy disk cache moves to `os.tmpdir()/gev-cache`
  (`GEV_CACHE_DIR` overrides); nothing is written to the deployment tree.
- Stage-by-stage deploy notes, the production baseline and the roadmap live in
  [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Project layout

| Path | What it is |
|---|---|
| `src/` | Host shell: TanStack Start + React, one route (`/`) that mounts the globe |
| `gev/` | Globe app: CesiumJS renderer, HUD/cockpit, data layers and `/api/*` proxy handlers (`gev/vite.config.js`) |
| `server/` | Nitro middleware: the production `/api` bridge and PWA/manifest chrome |
| `scripts/` | Build helpers, unit tests, API and browser smoke checks, deploy-artifact gate |
| `public/` | Static assets: icons, share card (`og.jpg`), 3D models (`public/models`) |
| `docs/` | [`ROADMAP.md`](docs/ROADMAP.md), [`ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`DATA_SOURCES.md`](docs/DATA_SOURCES.md) |

A module map (host shell ↔ `gev/` split, proxy wiring in dev vs production,
build pipeline) is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Community and licence

- **Bugs and ideas:** issues are open at
  <https://github.com/Kytosyn/gods-eye-view-grok/issues> — please include the
  layer or endpoint, what you expected and what you saw. The issue forms in
  [`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE) ask for exactly that;
  [`CONTRIBUTING.md`](CONTRIBUTING.md) covers running the app locally, the
  quality gates and the branch/PR flow.
- **Security:** report vulnerabilities privately through GitHub's private
  vulnerability reporting on this repository — see [`SECURITY.md`](SECURITY.md).
  Never paste API keys, tokens or `.env` contents into a public issue.
- **Upstream credit:** God's Eye View by
  [Bilawal Sidhu](https://github.com/bilawalsidhu/gods-eye-view) (MIT). The
  upstream licence text is kept at [`gev/LICENSE`](gev/LICENSE); the repository
  root `LICENSE` (MIT, with the upstream copyright line and a Kytosyn
  Technologies portion notice) lands with PR
  [#17](https://github.com/Kytosyn/gods-eye-view-grok/pull/17).
- **Code licence:** MIT. **Data licences:** not MIT — each source keeps its own
  licence and attribution, listed in [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).
