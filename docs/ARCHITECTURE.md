# Architecture

God's Eye View is a TanStack Start host shell that mounts a standalone CesiumJS
globe application (`gev/`). The globe app owns the renderer, the HUD/cockpit,
the data layers and the `/api/*` proxy handlers; the host shell owns the
document, routing, SSR entrypoint and the production serverless function. This
file is the module map: where things live, how a request reaches a proxy in dev
vs production, and what the build emits.

See [`../README.md`](../README.md) for what the product does and how to run,
test and deploy it, [`ROADMAP.md`](ROADMAP.md) for the verified status baseline
and [`DATA_SOURCES.md`](DATA_SOURCES.md) for every upstream and its licence.

## Repository layout

| Path | Role |
|---|---|
| `src/` | TanStack Start + React host shell |
| `src/routes/__root.tsx` | Document shell: `<head>` metadata, the versioned Cesium `widgets.css` `<link>`, `<div id="gev-mount">` |
| `src/routes/index.tsx` | The single route (`/`) |
| `src/components/gods-eye-view.tsx` | Injects `gev/shell.html` into `#gev-mount` and boots `gev/src/main.js` |
| `src/lib/` | Small host-shell modules: `og/` (share-card identity, `site.json`), `auth/` (fail-closed sign-in scaffolding, off by default), `app-data/`, `multiplayer/`, `db.ts`, `env.server.ts` |
| `gev/` | The CesiumJS globe application (the bulk of the code) |
| `gev/shell.html`, `gev/style.css` | Globe DOM shell and stylesheet injected into the host route |
| `gev/src/main.js` | Globe entrypoint: creates the Cesium viewer, registers data credits, registers the layer modules, starts the cockpit |
| `gev/src/data/` | Data layer modules and the proxy HTTP contracts (see below) |
| `gev/src/annotations/` | Annotation engine: places, outlines, footprints and the Overpass footprint resolver |
| `gev/src/voice/`, `gev/src/scenes/`, `gev/src/overlays/`, `gev/src/styles/` | Voice actions / realtime, scripted scenes, overlay widgets, style presets |
| `gev/vite.config.js` | Every `/api/*` proxy handler, defined once (`gevProxyPlugins()`, `collectGevMiddlewares()`) |
| `server/middleware/` | Nitro server middleware used by the production build |
| `scripts/` | Build helpers, unit tests, smoke checks, deploy gate and docs consistency gate |
| `docs/` | This file, `ROADMAP.md`, `DATA_SOURCES.md` |
| `public/` | Static assets: icons, `og.jpg` share card, 3D models (`public/models`, attribution in its README), `robots.txt` |
| `migrations/` | Optional local database migrations (Postgres/PGLite is not required to run the globe) |

**Auth scaffold (disabled).** `src/lib/auth/`, `src/lib/app-data/` and
`migrations/auth/` carry an inherited Grok App Builder federated sign-in /
connector bridge (`AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`).
Sign-in is off (`VITE_AUTH_ENABLED=false`) and every path fails closed, so
nothing in the built site renders or requests it; the code is kept rather than
deleted because removing it would change nothing deployed — God's Eye View runs
as a public site.

## Host shell ↔ globe app split

1. `src/routes/index.tsx` renders `src/components/gods-eye-view.tsx`.
2. The component writes `gev/shell.html` into `#gev-mount` and dynamically
   imports `gev/src/main.js` — the globe is a client-rendered island inside an
   SSR shell. The SSR document contains the title and `#gev-mount`; the HUD
   chrome (including the `#community-btn` GitHub link) is in the client chunk
   the document preloads.
3. `gev/src/main.js` sets `window.CESIUM_BASE_URL` from `gev/src/cesiumBase.js`,
   boots the Cesium `Viewer` (`gev/src/bootCache.js`, `gev/src/bootDebugBar.js`
   for the loading/debug surface), registers per-layer credits
   (`gev/src/data/dataCredits.js::registerDataCredits`) and constructs the
   `DataLayerManager` (`gev/src/data/manager.js`) with the layer modules:
   flights (OpenSky), military flights (adsb.lol), vessels (`aisLiveVessels.js`
   over `/api/ais-live`), satellites (CelesTrak), earthquakes (USGS direct),
   rocket launches, fires (FIRMS), CCTV, radio, bike share, terrain, and the
   bundled local layers (datacenters, dams, submarine cables, natural-earth
   regions, neighborhood polygons).

## `/api/*` proxies: one definition, two transports

Every proxy handler is written once in `gev/vite.config.js` as a Connect-style
middleware (`(req, res) => …`, which can also be driven from a `Request` via
`gev/connect-adapter.mjs`). Shared helpers live in
`gev/src/data/proxyHttp.js` (rate limiter, client key, request coalescing,
capped body reads, regional fetch, Overpass mirrors). Pure normalizers and
contract modules live in dedicated files so unit tests can import them without
a server: `keylessGeocode.js` and `geocodeProxy.js` (`/api/geocode`),
`wikiSearch.js` and `wikiProxy.js` (`/api/wiki`), `openskyRegion.js` (bbox /
anchor / default region and the adsb.lol regional fallback geometry),
`aisSources.js` (`/api/ais-live` multi-source merge), `openWatersAis.js`,
`pelyrAis.js`, `digitrafficAis.js` and `vesselCoverage.js` (keyless coverage
outline), `firmsCsv.js`, `terrainHeightsProxy.js`, and `keylessProxyGuard.js`
(per-mount rate limits, 60 s window, per-client + global). `clientKey(req, env)`
in `proxyHttp.js` is deployment-aware: with `VERCEL` set it uses the client IP
Vercel writes at the edge, otherwise the socket peer address.

**Dev / preview** — `gevProxyPlugins()` registers each mount on Vite's
middleware stack:

```
GET  /api/opensky            OpenSky states (anon or OAuth) + adsb.lol fallback
GET  /api/opensky-track      OpenSky /tracks/all by icao24
GET  /api/adsblol/mil        adsb.lol military aircraft
GET  /api/adsblol/trace      adsb.lol tar1090 trace by hex
GET  /api/adsbdb             callsign / aircraft lookup
GET  /api/ais-live           vessels: Open Waters (viewer region) + Digitraffic (Baltic) + Pelyr (opt-in)
GET  /api/ais-live/track     vessel track (empty keyless)
GET  /api/celestrak          TLEs (six constellation groups)
GET  /api/launches           Launch Library 2
POST /api/overpass           Overpass query (mirror failover, disk cache)
GET  /api/route              OSM routing
GET  /api/geocode            keyless place search (Nominatim → Photon → Overpass)
GET  /api/geocode/reverse    reverse geocoding (Nominatim → Photon)
GET  /api/wiki               keyless encyclopedic search (Wikidata + Wikipedia)
GET  /api/firms              NASA FIRMS active fires (key required)
GET  /api/tomtom             TomTom traffic-flow tiles + /api/tomtom/status
GET  /api/terrain/heights    Re:Earth terrain point lookup
GET  /api/gbfs               GBFS bike-share proxy
GET  /api/cctv               camera sources, health, stream info, frames/media
GET  /api/radio              Radio Browser directory + mirror discovery
GET  /api/regional-brief     Nominatim + Open-Meteo + Google News RSS / GDELT
GET  /api/weather-effects    Open-Meteo
GET  /api/military-installations  OSM installation context
GET  /api/google/nearby-places  keyed Google Places nearby search (when keyed)
GET  /api/google/text-search    keyed Google Places text search (when keyed)
POST /api/openai/hud-summary keyed HUD summary (when keyed)
POST /api/realtime/token     keyed OpenAI realtime client secret
POST /api/realtime/debug-log dev-only log sink (204 no-op on serverless)
GET/POST /api/setup/*        dev-only, loopback-only key setup panel
```

**Production** — the same handlers are collected by `collectGevMiddlewares()`
and served through:

- `server/middleware/gev-api.ts` — Nitro middleware that matches `/api/*`,
  converts the Node request into a `Request`, and calls
  `gev/connect-adapter.mjs::dispatchGevProxy`;
- `gev/connect-adapter.mjs` — adapts a web `Request`/`Response` to the Connect
  `(req, res)` handlers: it captures headers passed to `res.writeHead`, strips
  bodies on 204/205/304 and sets `duplex: "half"` on streaming POST bodies
  (without it every `POST /api/*` failed on the deployed function).

Sub-routes (for example `/api/geocode/reverse` or `/api/ais-live/track`) are
handled inside the mount handler because Connect prefix-matches.

`server/middleware/pwa-chrome.ts` serves the product's manifest
(`/manifest.webmanifest`) and head chrome for the production build, sharing
its logic with the dev plugin via `scripts/pwa-chrome-shared.mjs` +
`scripts/pwa-chrome-plugin.mjs`.

## Build pipeline

- `vite.config.ts` wires TanStack Start, React, Tailwind and the Nitro
  `vercel` preset. `npm run build` emits `.vercel/output` (static assets,
  `functions/__server.func/index.mjs`, `config.json`) and then runs
  `scripts/migrate.mjs`, which no-ops without `DATABASE_URL`.
- **Cesium assets are version-pinned.** `scripts/cesium-version.mjs` reads the
  version from `node_modules/cesium/package.json`; the build copies
  `node_modules/cesium/Build/Cesium` to `public/cesium/<version>/` and prunes
  any other entry so a stale tree cannot be emitted. `gev/src/cesiumBase.js`
  owns `cesiumBasePath()` / `cesiumBaseUrl()` and the build-injected
  `__GEV_CESIUM_VERSION__` / `__GEV_CESIUM_BASE_URL__`; consumers are
  `window.CESIUM_BASE_URL`, the boot probe, and the `widgets.css` link in
  `src/routes/__root.tsx`. The header
  `Cache-Control: public, max-age=31536000, immutable` for
  `/cesium/<version>/(.*)` comes from a Nitro `routeRules` entry emitted into
  `.vercel/output/config.json` ahead of the filesystem handle, mirrored in
  `vercel.json` for `/cesium/(.*)` and in the dev middleware.
- **Runtime caches** resolve through `gev/src/data/cacheRoot.js`: repo-local
  `.gev-cache/` in dev, `os.tmpdir()/gev-cache` on Vercel/Lambda
  (`VERCEL`/`AWS_LAMBDA_FUNCTION_NAME`), `GEV_CACHE_DIR` overrides both. No
  runtime write targets the deployment tree.
- **Share-card identity** — `src/lib/og/site.json` is baked into
  `virtual:og-identity` at build; the head chrome in `pwa-chrome-shared.mjs`
  emits canonical OG/Twitter tags and `/og.jpg` from `public/og.jpg`.
- **Deploy artifact** — `vercel.json` pins `framework: null`,
  `installCommand: npm ci`, `buildCommand: npm run build`, so Vercel serves the
  prebuilt Nitro output unchanged.

## Tests and gates

- `npm test` runs `node --test 'scripts/**/*.test.mjs'` (build helpers, smoke
  rules, proxy contracts, docs consistency), `node --test
  'gev/src/**/*.test.mjs'` (pure data normalizers, boot cache/debug bar,
  deploy adapter) and the TypeScript tests (`src/lib/app-data`,
  `src/lib/auth`). `scripts/docs-consistency.test.mjs` keeps `DATA_CREDITS`
  keys, relative README/docs links and the README's env-var table in step with
  the code.
- `npm run check:deploy` (`scripts/check-deploy-artifact.mjs`) runs 19
  deterministic assertions on the built `.vercel/output` without external
  network: config routes, the pinned Cesium tree and its immutable header
  route, the bundled `ws` AIS transport, the function entrypoint, and a boot of
  the real function (`srvx --prod`, `VERCEL=1`) that checks the app document,
  the `/api/geocode` 400/405 contract, `/api/firms` keyless state and that
  nothing was written to the checkout or output tree.
- `npm run test:api` (`scripts/api-smoke.mjs`) checks 16 served endpoints and
  assets against a base URL (default `http://127.0.0.1:8080`; `--url` and
  `--out` override the base and the report directory).
- `npm run test:browser` (`scripts/globe-smoke.mjs`) runs 14 checks in
  Chromium: canvas render, satellite basemap, layer counts, keyless search,
  desktop and mobile overflow, zero page errors and zero failed API requests.
  It refuses non-loopback hosts unless `BROWSER_ALLOW_EXTERNAL_HOST=1` is set,
  which is required to smoke production.
- CI (`.github/workflows/ci.yml`) runs `npm ci` → `typecheck` → `lint` →
  `build` → `check:deploy` → `test` on `main` pushes and every pull request.
