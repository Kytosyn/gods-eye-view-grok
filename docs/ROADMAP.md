# God's Eye View — Roadmap to Production-Ready

Last updated: 2027-01-01 (SGT) · Owner: gods-eye-view-grok (Others group, KS-5-B Hermes)

## Mandate (Eddy)

A light rebuild of the popular open-source "God's Eye View" project: an
open-source-intelligence globe with open community, open search across public
web information, satellite view, public aircraft tracking, and tanker/ship
tracking. Public data sources only. Repo: `Kytosyn/gods-eye-view-grok` (public).

Upstream: God's Eye View by Bilawal Sidhu, MIT (`gev/LICENSE`).

## What the repo is today

- **Host shell**: TanStack Start + React (`src/`), one route (`/`) that mounts
  `src/components/gods-eye-view.tsx`, which injects `gev/shell.html` into
  `#gev-mount` and boots `gev/src/main.js`.
- **Globe app**: `gev/` (175 tracked files, ~115k lines JS/CSS/HTML) — CesiumJS
  renderer, HUD/cockpit, 200+ data/policy modules, bundled local GeoJSON
  (natural earth, dams, datacenters, submarine cables, SF neighborhoods).
- **Data proxies**: ~25 `/api/*` handlers defined once in `gev/vite.config.js`.
  Dev serves them through Vite middleware; the production build serves the same
  Connect handlers through `server/middleware/gev-api.ts` +
  `gev/connect-adapter.mjs` (Nitro `vercel` preset).
- **Assets**: Cesium static bundle copied from `node_modules/cesium` to
  `public/cesium` at build (gitignored); 3D models in `public/models` with
  attribution in `public/models/README.md`; `public/og.jpg` share card.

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
| Active fires | NASA FIRMS VIIRS | **yes (`FIRMS_MAP_KEY`)** |
| Live vessels / tankers | AISStream WebSocket | **yes (`AISSTREAM_API_KEY`)** |
| Bike share | GBFS feeds | no |
| CCTV / traffic cameras | public camera feeds + Google Street View fallback | no / yes (Google) |
| Radio | Radio Browser | no |
| Terrain heights | Re:Earth point lookup | no |
| Regional brief | Nominatim + Open-Meteo + Google News RSS / GDELT | no |
| Weather effects | Open-Meteo | no |
| Location search / annotations | Google Geocoding + Places | **yes (`GOOGLE_MAPS_API_KEY`)** |
| HUD summary / voice | OpenAI | optional (`OPENAI_API_KEY`) |

Keys are optional everywhere the UI degrades honestly; the in-app "POWER UP"
panel (`/api/setup/*`) is dev-only and loopback-only. No secrets are committed.

## Verified baseline (1 Jan 2027, this checkout)

| Check | Result |
|---|---|
| `npm install` | ok (497 packages) |
| `npm run typecheck` | pass |
| `npm run build` | pass; emits `.vercel/output` (nitro vercel preset), no `DATABASE_URL` needed |
| `npm test` | **fail — 195 tests, 179 pass, 16 fail** |
| `npm run dev` on :8080 | boots; `GET /` 200 |
| Keyless proxies | `/api/opensky` 200, `/api/adsblol/mil` 200, `/api/launches` 200 |
| Keyed proxies | `/api/ais-live` 503 `missing-key`, `/api/firms` 503 `no_key` |
| Browser render check | **not run** (Playwright/browser tooling blocked in this unattended session; smoke script is `/workspace`-bound) |

## Stages

### Stage 1 — MVP (production feature set, keyless-first)

Acceptance checks:
- Clean clone → `npm install && npm run dev` → globe renders the Esri satellite
  basemap, live aircraft + satellites draw, layer controls work, **zero console
  errors**, desktop and 390×844 mobile.
- **Open search works with no API keys**: location search (and the annotation
  resolver's geocode path) must not hard-fail when `GOOGLE_MAPS_API_KEY` is
  absent. Add a `/api/geocode` proxy over Nominatim (already used for regional
  brief) with Overpass/Photon fallback, used when no Google key is present.
- **Vessel / tanker tracking (mandate item)** works on the public deployment:
  either a keyless public AIS feed, or AISStream with an operator-provided key
  and an honest "vessel feed not configured" state in the UI. Currently the
  layer is entirely dark keyless (503 `missing-key`).
- Active fires (NASA FIRMS) either keyed by operator or visibly marked
  unavailable keyless — no silent failure.
- Platform-chrome decision applied for a public Kytosyn deploy: the Grok
  branding injector (`scripts/grok-pwa-plugin.mjs`), `/__grok/` install assets,
  `PreviewHostBridge` and the App Builder `AGENTS.md` are sandbox-harness
  artefacts. Decide with Eddy what stays on a public Kytosyn site.
- No secrets in the tree; key setup endpoint stays dev-only and loopback-only.

### Stage 2 — Tests

Acceptance checks:
- `npm test` green on a clean clone.
- `gev/src/bootCache.test.mjs` and `gev/src/bootDebugBar.test.mjs` are wired
  into `npm test` (today they are not run by any script).
- `npm run typecheck`, `npm run build`, `npm run lint` green.
- New code (geocode proxy, keyless search fallback, vessel layer state) has unit
  tests; at least one repo-runnable browser smoke check that does not require
  `/workspace`.
- CI (GitHub Actions): install → typecheck → test → build on `main` and PRs.

### Stage 3 — Deploy

Acceptance checks:
- Vercel project `gods-eye-view-grok` created in team `kytosyns-projects` (no
  paid add-ons), production + preview URLs recorded in README.
- `/api/*` verified on the deployed Node function: OpenSky, adsb.lol, Overpass,
  CelesTrak, launches respond 200; keyed feeds return honest 503 payloads.
- No runtime filesystem writes in production (Overpass disk cache under
  `.gev-cache/` must be disabled or redirected on Vercel).
- AISStream (long-lived WebSocket) is not viable in a serverless function —
  either poll a keyless AIS source per request or run the vessel relay elsewhere.
- Cesium static assets present in the deployed build (`public/cesium` is copied
  from `node_modules` during build; confirm on Vercel).
- `startup.sh` (hardcoded `/workspace`) either fixed to be repo-relative or
  removed once Vercel is the deployment of record.

### Stage 4 — Docs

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

### Stage 5 — Polish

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

## Current gaps (as of 2027-01-01)

1. **No README, no docs/, no root LICENSE, no CI.** `gev/LICENSE` is the only
   licence text; code comments cite `docs/DATA_SOURCES.md`,
   `docs/pre-ship-audit-2026-07-01.md` and others that are not in this repo.
2. **`npm test` fails on a clean clone (16/195).** Failures are all tests that
   expect sandbox-only files not committed here: `.grok/app-env.json`,
   `.grok/skills/og/references`, and template/agent-doc checks
   (`scripts/*.test.mjs`). Tests also pin template-shipped behaviour this app
   has replaced.
3. **Keyless search is broken.** `gev/src/locations.js::searchAndFlyTo` throws
   `No Google Maps API key available for geocoding` → the UI shows "Search
   failed". A public-data geocoder (Nominatim/Overpass) is missing — direct
   conflict with "open search across public web information, public sources".
4. **Vessel / tanker tracking is dark keyless.** `/api/ais-live` returns 503
   `missing-key` without `AISSTREAM_API_KEY`; AISStream also needs a WebSocket
   the Vercel function cannot hold open. The mandate's ship-tracking item is
   not met on a keyless public deployment yet.
5. **NASA FIRMS active fires dark keyless** (503 `no_key`).
6. **No Vercel project yet**; Vercel CLI is not on `PATH` in this session
   (`$HOME/.local/share/com.vercel.cli` exists but team/login unverified).
7. **Runtime-write assumptions.** Overpass disk cache writes under
   `.gev-cache/` in the repo root — not possible on Vercel; also `startup.sh`
   and `scripts/browser-smoke.mjs` hardcode `/workspace`.
8. **Sandbox-harness artefacts committed**: `AGENTS.md` (Grok App Builder
   contract), `scripts/grok-pwa-plugin.mjs` (injects `grok.com` extensions
   script and the "Created with Grok" pill), `public/__grok/` install chrome,
   `<PreviewHostBridge />`. Needs an explicit keep/remove decision before a
   public Kytosyn deploy.
9. **No repo-runnable browser QA** in this environment: the Playwright smoke
   script requires output paths under `/workspace`; interactive browser tools
   were blocked for this unattended run, so the render check is still to do.
10. **Two GEV unit tests not wired into `npm test`**
    (`gev/src/bootCache.test.mjs`, `gev/src/bootDebugBar.test.mjs`).
11. **Very large single-file sources** (`gev/vite.config.js` 7.7k lines,
    `gev/style.css` 261 KB): maintenance risk for the polish stage; no
    functional blocker today.

## Open decisions for Eddy

- Vessel tracking path: approve a free AISStream sign-up (API key held as a
  Vercel env var, never committed), or accept a keyless public AIS alternative.
  Currently no key exists, so tanker/ship tracking is dark on deploy.
- Public branding: on a public Kytosyn deployment, keep or remove the Grok App
  Builder chrome (branding pill, `/__grok/` install page, sandbox `AGENTS.md`)?
- Optional operator keys: Google Maps (search/Place/Street View), Cesium ion
  (Bing photoreal), NASA FIRMS (fires), TomTom (traffic tiles) — which, if any,
  should the deployed site carry?
