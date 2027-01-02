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
  military aircraft from adsb.lol; callsign/aircraft lookups via adsbdb. On
  Vercel the proxy answers from a bounded adsb.lol regional snapshot first
  (OpenSky's cloud egress can stall); off Vercel OpenSky is primary and
  adsb.lol is the regional fallback.
- **Ships and tankers** — multi-source live AIS: Open Waters AIS for the
  viewer's region (bounded ≤400 sq deg, free personal plan; default region
  1.0–1.6°N, 103.5–104.3°E) when `OPENWATERS_API_TOKEN` is configured, keyless
  Fintraffic Digitraffic open AIS for the **Baltic Sea** always, and optional
  Pelyr AIS (REST, disabled unless `PELYR_ENABLED=1`). Coverage and credits are
  labelled in the UI. Tankers are ship type 80–89.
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
| CCTV cameras | City of Austin; Caltrans; TfL | Open data terms; TfL Open Data (contains OS data © Crown copyright) |
| Radio / bike share | Radio Browser; GBFS operator feeds | Public-domain directory / operator terms |
| Terrain / weather / news | Re:Earth / Mapterhorn; Open-Meteo; Google News RSS, GDELT | CC BY 4.0 / CC BY 4.0 / publisher terms apply |

The full source, licence, attribution, env var and rate-limit list is in
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md); the layer-by-layer table is in
[`docs/ROADMAP.md`](docs/ROADMAP.md#data-sources-public-only). Bundled 3D models
are CC BY 4.0 (see [`public/models/README.md`](public/models/README.md)) and
submarine-cable geometry is CC BY-NC-SA 3.0 (TeleGeography) — the MIT code
licence does not cover third-party data.

## Run it locally

Requires Node.js 22+ (CI runs Node 22) and npm.

```bash
npm ci
npm run dev        # http://localhost:8080 (strictPort)
```

Built output (the same `.vercel/output` that Vercel serves):

```bash
npm run build      # no DATABASE_URL needed; emits .vercel/output
npm run preview    # built output on http://127.0.0.1:8081 (strictPort)
```

Verified on a clean clone of this branch (`main` `98050ae` + these docs) on
2 Jan 2027 SGT: `npm ci` installs 496 packages; `npm run typecheck` and
`npm run lint` pass;
`npm run build` succeeds and `npm run preview` answers 200 on `/` and
`/api/wiki`; `npm run dev` answers 200 on `:8080`. `npm test` is green —
**451 tests, 447 pass, 0 fail, 4 skipped** after a build (451 tests, 443 pass,
0 fail, 8 skipped before a build: the four extra skips are the deploy-artifact
and bundled-AIS-transport tests that need `.vercel/output`). The skipped tests
are environment-gated (build output or sandbox-only fixtures), never failures.

`npm run preview` runs Vite's preview server (middleware path). To exercise the
real serverless function — the Nitro path Vercel runs — serve `.vercel/output`
directly, or rely on `npm run check:deploy`, which boots it for you:

```bash
cd .vercel/output/functions/__server.func
VERCEL=1 ../../../../node_modules/.bin/srvx --prod --port 8090 --host 127.0.0.1 \
  --static ../../static ./index.mjs
```

## Optional keys

Every key is optional. Without a key the affected layer degrades honestly (for
example `KEY REQUIRED`, Baltic-only AIS, anonymous OpenSky) rather than failing
silently. Put keys in `.env` (gitignored) or the deployment's environment.

| Env var | What it unlocks | When unset |
|---|---|---|
| `GOOGLE_MAPS_API_KEY` | Google 3D Tiles / Photoreal, Google Geocoding + Places, Street View camera fallback | Esri basemap; keyless `/api/geocode` + `/api/wiki`; no Street View fallback |
| `CESIUM_ION_TOKEN` | Cesium ion (Bing photoreal) stack | Esri basemap |
| `FIRMS_MAP_KEY` | NASA FIRMS active fires | `KEY REQUIRED` in the layer panel (HTTP 200, no console error) |
| `TOMTOM_API_KEY` | TomTom live traffic-flow tiles | Overpass road geometry only |
| `OPENWATERS_API_TOKEN` | Live AIS for the viewer's region (Open Waters free personal plan, bounded ≤400 sq deg) | The AIS layer falls back to keyless Digitraffic (Baltic Sea only, labelled) |
| `PELYR_API_KEY` + `PELYR_ENABLED=1` | Optional Pelyr AIS REST source (see [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md) for its licence; off by default) | Pelyr source reported as `disabled`; other AIS sources unaffected |
| `OPENSKY_CLIENT_ID` + `OPENSKY_CLIENT_SECRET` | Authenticated OpenSky (higher budget) | Anonymous OpenSky with adaptive caching |
| `OPENAI_API_KEY` | HUD summary and voice | HUD summary / voice off, everything else works |
| `AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET` | Optional federated sign-in (fail-closed: configured only when `VITE_AUTH_ENABLED=true` **and** all three are set) | Sign-in off; the app runs as a public site |
| `GEV_CACHE_DIR` | Disk-cache root (default `.gev-cache/` in dev, `os.tmpdir()/gev-cache` on Vercel) | Default per-environment cache root |

The in-app "POWER UP" key setup panel (`/api/setup/*`) is dev-only and
loopback-only; production builds never call it.

## Quality gates

| Command | What it covers |
|---|---|
| `npm run typecheck` | `tsc --noEmit` over the TypeScript host shell |
| `npm run lint` | ESLint over the repo, including `scripts/` |
| `npm test` | Unit tests: `scripts/`, `gev/src/`, and the TypeScript tests (451 tests) |
| `npm run build` | Vite + Nitro production build; version-pins and copies the Cesium bundle |
| `npm run check:deploy` | 19 deterministic assertions on the built `.vercel/output`, including booting the real serverless function |
| `npm run test:api [-- --url <base> --out <dir>]` | 16 served-endpoint checks (app document, Cesium assets, proxies, honest keyless states) |
| `npm run test:browser [-- --url <base> --out <dir>]` | 14 Playwright globe smokes: render, layers, search, mobile layout, no console/page errors, no failed API requests |

`test:api` and `test:browser` default to `http://127.0.0.1:8080`; reports and
screenshots go to `artifacts/` (gitignored). `test:browser` refuses non-loopback
hosts unless `BROWSER_ALLOW_EXTERNAL_HOST=1` is set — required to smoke the
deployed site:

```bash
BROWSER_ALLOW_EXTERNAL_HOST=1 npm run test:browser -- --url https://gods-eye-view-grok.vercel.app
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `npm ci` →
`typecheck` → `lint` → `build` → `check:deploy` → `npm test` on every pull
request and push to `main`.

## Deploy

Production runs on Vercel in the `kytosyns-projects` team:
<https://gods-eye-view-grok.vercel.app>. `main` is connected to production —
merging a pull request to `main` auto-deploys (there are no Vercel credentials
on the bot host; merges deploy, nothing to run locally).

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
- Vercel **preview** deployments sit behind Vercel Authentication (an SSO
  redirect from outside); verify on production after merge. The GitHub Actions
  `verify` check and the Vercel status on the commit are the merge gates.
- Stage-by-stage deploy notes, the production baseline and the roadmap live in
  [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Troubleshooting and known upstream behaviour

- **`FIRMS_MAP_KEY` in your shell** flips `/api/firms` out of the keyless
  state, which changes two tests that assert the keyless `no_key` response.
  Run `env -u FIRMS_MAP_KEY npm test` and
  `env -u FIRMS_MAP_KEY npm run check:deploy` for the clean result (CI and the
  deploy gate strip it themselves).
- **Port already in use.** Both `dev` (`:8080`) and `preview` (`:8081`) use
  `strictPort`, so a second server fails fast instead of picking another port.
  Stop the other server or pass `-- --port <n>` (the last `--port` wins).
- **Cold public mirrors.** Overpass mirrors and CelesTrak can be slow or
  throttle a cold serverless instance (Overpass has a 22 s timeout and mirror
  failover). A single 502 on a cold run is usually the upstream, not the app —
  retry once.
- **OpenSky from Vercel** may stall on cloud egress; the proxy bounds the call,
  backs off and falls back to a labelled adsb.lol regional snapshot, and
  degrades with an explicit 503 (`degraded: true`, `Retry-After`) rather than
  an opaque error.
- **Keyless AIS starts in the Baltic.** Without `OPENWATERS_API_TOKEN` only
  Fintraffic Digitraffic (Baltic Sea) has coverage; the layer panel says so and
  draws the coverage outline.

## Project layout

| Path | What it is |
|---|---|
| `src/` | Host shell: TanStack Start + React, one route (`/`) that mounts the globe |
| `gev/` | Globe app: CesiumJS renderer, HUD/cockpit, data layers and `/api/*` proxy handlers (`gev/vite.config.js`) |
| `server/` | Nitro middleware: the production `/api` bridge and PWA/manifest chrome |
| `scripts/` | Build helpers, unit tests, API and browser smoke checks, deploy-artifact gate, docs consistency gate |
| `public/` | Static assets: icons, share card (`og.jpg`), 3D models (`public/models`), `robots.txt` |
| `docs/` | [`ROADMAP.md`](docs/ROADMAP.md), [`ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`DATA_SOURCES.md`](docs/DATA_SOURCES.md) |

A module map (host shell ↔ `gev/` split, proxy wiring in dev vs production,
build pipeline) is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Community and licence

- **Bugs and ideas:** issues are open at
  <https://github.com/Kytosyn/gods-eye-view-grok/issues> — please include the
  layer or endpoint, what you expected and what you saw.
- **Upstream credit:** God's Eye View by
  [Bilawal Sidhu](https://github.com/bilawalsidhu/gods-eye-view) (MIT). The
  upstream licence text is kept at [`gev/LICENSE`](gev/LICENSE). A repository
  root `LICENSE` (MIT, upstream copyright line, Kytosyn Technologies portion
  notice and a third-party-data note) is carried in
  [PR #17](https://github.com/Kytosyn/gods-eye-view-grok/pull/17) and not yet on
  `main`.
- **Code licence:** MIT. **Data licences:** not MIT — each source keeps its own
  licence and attribution, listed in [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md),
  which doubles as the third-party notices index (ODbL 1.0, CC BY 4.0,
  CC BY-SA 4.0, CC BY-NC-SA 3.0 TeleGeography cables, Pelyr Data Licence 2.0,
  Open Waters AIS non-commercial terms).
