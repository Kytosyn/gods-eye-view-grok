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
  `public/cesium/<cesium-version>/` at build (version read from
  `node_modules/cesium/package.json`, gitignored) and served from the
  version-pinned `/cesium/<cesium-version>/` base with
  `Cache-Control: public, max-age=31536000, immutable`; 3D models in
  `public/models` with attribution in `public/models/README.md`; `public/og.jpg`
  share card.

### Data sources (public only)

| Layer | Source | Key needed |
|---|---|---|
| Satellite basemap (default) | Esri World Imagery | no |
| Photoreal / Bing stack | Google 3D Tiles, Cesium ion | yes (`GOOGLE_MAPS_API_KEY`, `CESIUM_ION_TOKEN`) |
| Aircraft (civil) | OpenSky Network (anon fallback) + adsb.lol regional fallback (ODbL) | no (OAuth optional) |
| Military aircraft | adsb.lol | no |
| Satellites / TLEs | CelesTrak (+ bundled fallback snapshot, `npm run refresh:tle`) | no |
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

## Stage 1 — MVP delivery (1 Jan 2027)

Shipped in this stage (keyless-first, public data only):

- **Keyless public geocoder** — `gev/src/data/keylessGeocode.js` (pure
  normalizers) + `geocodeProxy()` in `gev/vite.config.js`:
  `GET /api/geocode?q=&lat=&lon=&limit=` (Nominatim → Photon → Overpass,
  in-memory cache, 1 req/s Nominatim slot shared with the regional brief) and
  `GET /api/geocode/reverse?lat=&lon=` (Nominatim → Photon). Wired into
  `locations.js::searchAndFlyTo` (view-biased), `annotationResolver.js::
  geocodePlace` and the voice geocode/reverse helpers in `gevActions.js` — all
  fall back to `/api/geocode` only when no Google key is configured. Added
  `geocode-osm` + updated AIS attribution entries (`openwaters`, `digitraffic`,
  `pelyr`) in `dataCredits.js`.
- **Keyless vessel / tanker tracking** — `gev/src/data/digitrafficAis.js` +
  `/api/ais-live` now serves Fintraffic Digitraffic open AIS (Baltic Sea,
  CC BY 4.0, no key/sign-up) when `AISSTREAM_API_KEY` is absent, in the same
  row shape as AISStream (names, IMO, destination, numeric ship type → TANKER
  for 80-89, speed/COG/heading, fix time). Cached 20 s fresh / 10 min stale,
  honest `stale`/`down` payloads; `/api/ais-live/track` answers empty keyless.
  Layer `getStats().source` reports "Digitraffic Open AIS (Baltic Sea)" so the
  layer panel reads truthfully.
- **Active fires keyless** — `/api/firms` answers HTTP 200
  `{error:'no_key', keyRequired:true, fires:[]}` instead of 503, so browsers
  no longer log a failed resource load while the UI still shows
  "UNAVAILABLE · NASA FIRMS · LIVE · KEY REQUIRED".
- **Open community entry point** — `#community-btn` in the top action row
  (`gev/shell.html` + `gev/style.css`) links to
  https://github.com/Kytosyn/gods-eye-view-grok.
- **Production console hygiene** — `initKeySetup()` no longer polls the
  dev-only `/api/setup/status` in production builds (that 404 was a console
  error on every production page load).

Verified (1 Jan 2027, this checkout):

| Check | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run build` | pass; `.vercel/output` re-emitted |
| `npm test` | unchanged baseline — 195 tests, 179 pass, 16 fail (sandbox-only `.grok` fixtures; Stage 2) |
| `npm run lint` | 1 pre-existing error (`src/lib/app-data/client.server.ts` empty block) + 1 warning (Stage 2) |
| `GET /api/geocode?q=Tokyo` | 200, provider nominatim, types `administrative_area_level_1` |
| `GET /api/geocode?q=Sixth Street Austin&lat=30.27&lon=-97.74` | 200, returns Austin TX (view-biased) |
| `GET /api/geocode/reverse?lat=30.2747&lon=-97.7403` | 200, "Austin, Travis County, Texas, United States" |
| `GET /api/ais-live` (keyless) | 200, 757 vessels / 92 tankers, 44 MMSI-only names, status `live` |
| `GET /api/firms` (keyless) | 200 `keyRequired:true` (was 503) |
| Production preview (`:8081`, Nitro build) | `/api/geocode`, `/api/geocode/reverse`, `/api/ais-live`, `/api/firms` all 200 |
| Browser render (Playwright, Chromium 1260, dev :8080 and preview :8081) | globe canvas renders with imagery (pixel stats: 87/96 desktop and 96/96 mobile cells carry detail), no page errors, desktop 1440×900 scrollWidth 1440, mobile 390×844 scrollWidth 390, 4-icon action row incl. Community link at 36×36. Search "Tokyo" → `📍 Tokyo Japan`; flights 10.2K, satellites 801, vessels "Digitraffic Open AIS (Baltic Sea) · just now · 756–758", FIRMS "KEY REQUIRED" |
| Console errors | One only, environment-caused: `https://grok.com/grok-app-builder/extensions.js` blocked (grok.com answers 403 to this host). The branding injector is the pending platform-chrome decision — not app code |

Still open after Stage 1:
- ~~Platform-chrome decision for a public Kytosyn deploy (Grok branding script,
  `/__grok/` install chrome, `AGENTS.md`, `PreviewHostBridge`) — Eddy.~~
  **Resolved in CoS review cycle 1 (1 Jan 2027, card t_75efc41f):** the Grok App
  Builder chrome is sandbox scaffolding, not product — removed from the build and
  the repo, replaced by the product's own manifest and icons.
- `git push` to `Kytosyn/gods-eye-view-grok` — blocked by the Hermes
  single-query approval guard in this unattended session; commits are local.
- Deploy to Vercel (Stage 3).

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
  multi-source AIS — keyless Digitraffic (Baltic Sea, always on), Open Waters
  AIS for the viewer's region when `OPENWATERS_API_TOKEN` is configured (free
  personal plan, bounded to 400 sq deg), and Pelyr (opt-in via `PELYR_ENABLED=1`).
  One failing source never takes the others down.
- Active fires (NASA FIRMS) either keyed by operator or visibly marked
  unavailable keyless — no silent failure.
- Product chrome is the product's own: no sandbox branding injector, no
  `/__grok/` install page, no App Builder `AGENTS.md`, no `PreviewHostBridge`
  (CoS review cycle 1, card t_75efc41f); the manifest is served at
  `/manifest.webmanifest` as "God's Eye View".
- No secrets in the tree; key setup endpoint stays dev-only and loopback-only.

### Stage 2 — Tests, shipped in this stage (1 Jan 2027)

What shipped:

- **Unit tests for the Stage 1 data adapters** — `gev/src/data/keylessGeocode.test.mjs`
  (Nominatim/Photon/Overpass search normalizers, Google type mapping, viewport
  bounds, reverse geocoding) and `gev/src/data/digitrafficAis.test.mjs`
  (heading/COG normalisation, metadata indexing, row shape, tanker 80–89
  classification, coverage/source honesty, `vesselLabels.normalizeVesselType`).
- **Globe unit tests wired into `npm test`** — `gev/src/bootCache.test.mjs` and
  `gev/src/bootDebugBar.test.mjs` (previously not run by any script) now run
  via `node --test 'gev/src/**/*.test.mjs'`.
- **Repo-runnable headless-browser smoke check** — `scripts/globe-smoke.mjs`
  (`npm run test:browser [-- --url <base>] [--out <dir>]`). No `/workspace`
  dependency: Chromium is discovered from `GEV_CHROMIUM_EXECUTABLE` /
  Playwright cache; screenshots + `report.json` land in `artifacts/globe-smoke`.
  13 checks: globe render (canvas + pixel stats), satellite basemap, desktop +
  mobile overflow, keyless search "Tokyo" (`/api/geocode` 200), aircraft layer
  count, satellites layer count, vessel layer UI + `/api/ais-live` payload
  (keyless Digitraffic), no page errors, no app console errors, no failed API
  requests. Platform-chrome `extensions.js` failures are classified separately.
- **Template test hygiene** — the inherited injector tests now isolate the
  workspace identity (an empty cwd) instead of inheriting this app's
  `src/lib/og/site.json` + `public/og.jpg`; the two og-skill-doc tests skip
  when the sandbox-injected `.grok/skills/og` is absent; `.grok/app-env.json`
  (`VITE_AUTH_ENABLED=false`) is committed (with a `.gitignore` exception) so a
  clean clone resolves sign-in OFF the same way in dev and build.
- **Lint green** — fixed the empty catch block in `src/lib/app-data/client.server.ts`
  and removed a stale eslint-disable directive in `src/lib/auth/use-current-user.ts`.
- **CI** — `.github/workflows/ci.yml`: Node 22, `npm ci` → typecheck → lint →
  test → build on `main` pushes and PRs.

Verified (1 Jan 2027, this checkout):

| Check | Result |
|---|---|
| `npm test` | **pass — 280 tests, 278 pass, 0 fail, 2 skipped** (195 scripts incl. 2 sandbox-only skips, 30 gev, 55 ts) |
| `npm run typecheck` | pass |
| `npm run lint` | pass (0 errors, 0 warnings) |
| `npm run build` | pass; `.vercel/output` re-emitted |
| `npm run check:auth` (dev :8080) | agree — sign-in off |
| `npm run test:browser -- --url http://127.0.0.1:8080` (dev) | **13/13 pass** — desktop 77–86/96 + mobile 95/96 pixel-detail cells, search Tokyo → `📍 Tokyo Japan`, flights ~10.0K (OpenSky), satellites 801 (CelesTrak), vessels 757 (`Digitraffic Open AIS (Baltic Sea)`), no overflow (1440/1440, 390/390), 0 page errors, 0 app console errors (3 platform-chrome `extensions.js` blocked-resource warnings only) |
| `npm run test:browser -- --url http://127.0.0.1:8081` (built preview) | **13/13 pass** — same checks on the Nitro build; flights 10.0K, satellites 801, vessels 757, `/api/ais-live` 200 `sourceLabel: Digitraffic Open AIS (Baltic Sea)` |

Still open after Stage 2:
- `git push` to `Kytosyn/gods-eye-view-grok` — blocked by the Hermes
  single-query approval guard in this unattended session; commits are local.
- CI workflow has not run on GitHub yet (it runs on the first push).
- Deploy to Vercel (Stage 3).

CoS review cycle 3 — CelesTrak cold-instance fallback (card `t_fe0ce3de`, branch
`bot/t_fe0ce3de`, PR #11). Restacked onto `main` `98050ae` on 2 Jan 2027 (card
`t_3e4664ab`) with a merge commit (`git merge origin/main`, never a force-push):
the branch carries **no** stacked PR — PR #8's globe-smoke work and PR #10's
`outboundIdentity.js` are both absent, so the diff against `main` is the
CelesTrak work only. PR #10 (shared outbound User-Agent) is still open; when it
lands, `TLE_UPSTREAM_USER_AGENT` in `celestrakProxy.js` and the literal in
`scripts/refresh-tle-fallback.mjs` fold into `userAgent('celestrak-proxy')`.

Mandate risk: a cold serverless instance (empty `os.tmpdir()/gev-cache`) on a
throttled egress IP answered `502 celestrak fetch failed and no cache available`
and the satellite layer went empty. CelesTrak answers 403 for any GP group the
IP downloaded in the previous 2 h (shared Vercel egress IPs hit this constantly),
and went fully HTTP 500 on 2 Jan 2027 ~02:45 UTC — production served
`502 {"error":"celestrak fetch failed and no cache available"}` (3/3) and the
layer row read `UNAVAILABLE · CelesTrak · CelesTrak unreachable`.

What shipped:

- **Bundled TLE snapshot** — `gev/src/data/tleFallback/<group>.tle` +
  `snapshot.json` for the six core `CATALOG_GROUPS` (`stations`, `visual`,
  `gps-ops`, `glo-ops`, `galileo`, `geo`): **804 TLEs, 132,660 bytes**
  (`fetched_at` 2026-12-31T23:49:13.190Z; per group: count, bytes, min/max TLE
  epoch, sha256). `gev/src/data/tleFallbackBundle.js` is the generated JS copy
  the proxy imports (the Nitro function bundles JS imports, not loose source
  files); `gev/src/data/tleFallback.test.mjs` (4 tests) asserts the `.tle`
  files, `snapshot.json` and the bundle module agree byte-for-byte.
- **Refresh script** — `npm run refresh:tle` (`scripts/refresh-tle-fallback.mjs`)
  refetches the six groups live (1 s apart, same outbound User-Agent),
  normalizes to LF and rewrites the `.tle` files, `snapshot.json` and the bundle
  module; `npm run refresh:tle -- --from-dir <dir>` rebuilds offline from
  `tle_<group>.txt` / `<group>.tle` captures. Any upstream failure exits 1
  without touching existing files.
- **Not bundled**: `starlink` (dense shell, ~1.76 MB / 10,495 TLEs live) and
  `active` (~2.64 MB / 15,698 TLEs live) — too heavy for the deployed function.
  A throttled/unreachable cold instance for those returns an honest 502
  (`x-tle-cache: NONE`, `Cache-Control: no-store`, body `celestrak upstream
  throttled and no cache or bundled snapshot available for group "<group>"`).
  `rocketLaunches.js` already catches the failed `active` lookup and keeps the
  launches layer.
- **`celestrakProxy()` extracted** to `gev/src/data/celestrakProxy.js`
  (`createCelestrakProxy({ fetchImpl, now, cacheDir, fallback, log })`,
  registered from `gevProxyPlugins()`), fallback order: fresh cache (`HIT`) →
  refresh (`MISS`) → stale cache (`STALE-ERROR`) → bundled snapshot
  (`BUNDLED-FALLBACK`, plus `x-tle-snapshot: <fetched_at>`) → 502 (`NONE`).
  The extracted module carries the `/api/celestrak` 60/min + 300/min
  `keylessProxyGuard` limiter that main's inline handler had (the 61st request
  from one client is a 429, `keylessProxyGuard.test.mjs` passes).
- **Honest age/staleness label** — degraded 200s carry `x-tle-age-seconds`
  (seconds since the snapshot `fetched_at` for `BUNDLED-FALLBACK`, since the
  cache entry was written for `STALE-ERROR`; absent on live `HIT`/`MISS`).
  `gev/src/data/tleFreshness.js` (pure, unit-tested) classifies those headers
  and `satellites.js` surfaces one label in `getStats()` (`status: 'fallback'`
  or `'stale'`, `error`, `tleFallback`, `tleAgeSeconds`, `tleSnapshot`), which
  the layer control renders as e.g. `FALLBACK · CelesTrak · bundled TLE snapshot
  from 2026-12-31 23:49 UTC (27 h 1 min old)` — never `just now` for a snapshot.
- **Outbound User-Agent** — `TLE_UPSTREAM_USER_AGENT` in
  `gev/src/data/celestrakProxy.js` (and the same string in
  `scripts/refresh-tle-fallback.mjs`) is `GodsEyeView/0.1 (celestrak-proxy;
  +https://github.com/Kytosyn/gods-eye-view-grok)`: the upstream author's repo
  URL is gone from the CelesTrak path.
- **Throttle handling** — an upstream 403 whose whitespace-collapsed body
  matches "has not updated since your last successful download" (CelesTrak wraps
  the sentence at ~70 columns) sets a per-group backoff until the last-download
  timestamp named in the body + 2 h + 1 min, clamped to [1 min, 2 h] (30 min if
  unparseable). Requests during the backoff skip upstream and serve cache or
  snapshot; the first request after it retries upstream.
- **Edge caching** — `/api/celestrak` 200s carry `Cache-Control` via the shared
  `edgeCacheControl()` helper (`gev/src/data/proxyHttp.js`): live data
  `public, max-age=600, s-maxage=21600, stale-while-revalidate=86400`
  (`s-maxage` = TLE TTL, 6 h) so one upstream fetch per group is shared across
  Vercel edge instances and viewers; degraded (`STALE-ERROR` / `BUNDLED-FALLBACK`)
  `public, max-age=120, s-maxage=600, stale-while-revalidate=3600` so a PoP
  retries upstream sooner instead of pinning fallbacks; 400/500/502 `no-store`.
  Other keyless proxies audited: OpenSky is deliberately `no-store` (credits /
  auth), Overpass `public, max-age=15`, launches `public, max-age=900`, GBFS
  per-endpoint — left unchanged.
- **Tests** — `gev/src/data/celestrakProxy.test.mjs` (10 HTTP-level tests behind
  a real `node:http` server, stubbed fetch, injected clock, temp disk cache, no
  live network):
  1. `normal refresh: 200 MISS with Cache-Control s-maxage, then HIT with no second upstream fetch`
  2. `disk cache persists across instances: a second proxy on the same cache dir serves HIT with no upstream call`
  3. `throttled 403 with no cache → 200 BUNDLED-FALLBACK with x-tle-snapshot and the bundled TLEs`
  4. `degraded 200s carry an honest age header: BUNDLED-FALLBACK from the snapshot fetched_at, STALE-ERROR from the cache entry`
  5. `throttled 403 backs the group off instead of retrying: requests inside the 2 h window serve the snapshot, after it upstream is tried again`
  6. `non-throttle upstream failure (HTTP 500) with no cache still serves the bundled snapshot`
  7. `throttled 403 with a stale cache entry → 200 STALE-ERROR serving the cached TLEs`
  8. `throttled 403 for an unbundled group (starlink) with no cache → 502, x-tle-cache NONE, honest message`
  9. `unknown group with a plain 403 and no snapshot → 502 and no upstream retry during the backoff`
  10. `invalid group names return 400 and never fetch upstream`
  plus `gev/src/data/tleFreshness.test.mjs` (6 tests: age parsing/format,
  snapshot UTC formatting, header classification, summary precedence, and that
  `layerFeedState()` reads the label as `fallback`/`stale`, never `nominal`).

Verified (2 Jan 2027, branch `bot/t_fe0ce3de` rebased by merge onto
`origin/main` `98050ae`, PR #10 de-stacked, build present):

| Check | Result |
|---|---|
| `npm test` (`env -u FIRMS_MAP_KEY`) | **pass — 465 tests, 461 pass, 0 fail, 4 skipped** (scripts 206 / 202 pass / 4 skipped; gev 193 pass; ts 66 pass) |
| `npm run typecheck` / `npm run lint` / `npm run build` / `npm run check:deploy` | pass (0 errors, 0 warnings; deploy artifact **19/19**) |
| built function `:8097` (`VERCEL=1 srvx --prod`, clean `GEV_CACHE_DIR`), live upstream, `GET /api/celestrak/stations` | 200 `x-tle-cache: MISS`, 11 TLEs, `cache-control: public, max-age=600, s-maxage=21600, stale-while-revalidate=86400`; second request `HIT` |
| built function `:8098`, CelesTrak simulated unreachable (fetch shim answering 500 for `celestrak.org`), clean cache | `stations` / `geo` 200 `x-tle-cache: BUNDLED-FALLBACK`, `x-tle-snapshot: 2026-12-31T23:49:13.190Z`, `x-tle-age-seconds: 97225`, `cache-control: public, max-age=120, s-maxage=600, stale-while-revalidate=3600` (11 / 548 TLE lines); `starlink` 502 `x-tle-cache: NONE`, `cache-control: no-store` |
| browser on the built function, CelesTrak unreachable | satellites row `FALLBACK · CelesTrak · bundled TLE snapshot from 2026-12-31 23:49 UTC (27 h 1 min old)`, count **801**, chip class `feed-fallback`, all 6 groups `BUNDLED-FALLBACK`, 0 console errors |
| browser on the built function, live upstream | satellites row `CelesTrak · just now`, count **803**, `getStats().status: nominal`, no fallback label |
| `BUNDLED-FALLBACK` 200 + `x-tle-snapshot`; `STALE-ERROR`; honest 502 for `starlink`/`active` | covered by the in-process tests (stubbed 403/500 + empty cache) and the built-function outage run above |

### Stage 2 — Tests (acceptance checks)
- `npm test` green on a clean clone.
- `gev/src/bootCache.test.mjs` and `gev/src/bootDebugBar.test.mjs` are wired
  into `npm test` (today they are not run by any script).
- `npm run typecheck`, `npm run build`, `npm run lint` green.
- New code (geocode proxy, keyless search fallback, vessel layer state) has unit
  tests; at least one repo-runnable browser smoke check that does not require
  `/workspace`.
- CI (GitHub Actions): install → typecheck → test → build on `main` and PRs.

### Stage 3 — Deploy, prepared in this stage (1 Jan 2027)

**Status: code-ready, not live.** No Vercel project exists for
`Kytosyn/gods-eye-view-grok` in team `kytosyns-projects`
(`https://gods-eye-view-grok.vercel.app` → 404; no Vercel commit status on the
pushed branch) and this host has no Vercel credentials (`VERCEL_TOKEN` unset, no
`~/.local/share/com.vercel.cli/auth.json`, `vercel` not on `PATH`). Everything
a Vercel import needs is committed and verified against the real Nitro build
output; creating the project is Eddy's one dashboard action.

Shipped on branch `bot/t_431f55a7`:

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
  - `server/middleware/gev-api.ts` now sets `duplex: "half"` on streaming POST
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
  — 14 checks: app document + version-pinned Cesium static assets, OpenSky,
  adsb.lol, CelesTrak (`stations`), launches, Overpass, keyless geocode,
  keyless encyclopedic search (`/api/wiki?q=Rotterdam`, added in CoS review
  cycle 2), keyless Digitraffic vessels + track, FIRMS honest keyless state,
  TomTom status, terrain heights, debug-log POST. `cesium_static_assets` reads
  the versioned base from the served `/` document
  (`/cesium/<version>/Widgets/widgets.css`), requests
  `<base>Cesium.js` + `<base>Workers/createVerticesFromHeightmap.js`, and
  requires `cache-control` on `Cesium.js` to carry `max-age=` ≥ 604800
  (604800 = 7 days; it reports the measured header when it does not). Writes
  `artifacts/api-smoke/report.json`. (15 checks with the `/api/wiki` check.)
- **`vercel.json`** — `framework: null`, `installCommand: npm ci`,
  `buildCommand: npm run build` (Nitro writes `.vercel/output`; function
  runtime `nodejs24.x`; `.vercel/output/static/cesium/<version>` 21.6 MiB
  present), plus `headers` for `/cesium/(.*)` →
  `Cache-Control: public, max-age=31536000, immutable`. The same rule is
  emitted into `.vercel/output/config.json` from the Nitro `routeRules`
  (`/cesium/<version>/**`) so the filesystem handle serves the tree with it.
- **`startup.sh`** — repo-relative (`cd "$(dirname "$0")"`), no `/workspace`.

Deploy-artifact gate, added on `bot/t_c2096f2c` (stacked on `bot/t_431f55a7`,
PR #2):

- **`scripts/check-deploy-artifact.mjs`** — `npm run check:deploy [-- --out <dir>]`
  (default report dir `artifacts/deploy-artifact`; `VERCEL_OUTPUT_DIR` points it
  at another build output). 18 deterministic assertions on `.vercel/output`,
  with no external network call and no dev server:
  - `config.json` parses; routes carry `{handle:"filesystem"}` and the
    `/(.*)` → `/__server` dest route after it;
  - the Cesium version resolves from `node_modules/cesium/package.json`
    (`cesium_version_resolved`, 1.145.0 on this checkout) and the bundle lives
    under that pinned directory: `static/cesium/<version>/Cesium.js` (≥ 1 MB),
    a non-empty `static/cesium/<version>/Workers/` (110 files), and ≥ 20 MiB
    under `static/cesium/<version>` (21.6 MiB in 392 files);
  - `cesium_unversioned_path_absent` — no bare `static/cesium/Cesium.js` and no
    stale sibling entry beside the pinned version directory;
  - `cesium_immutable_header_route` — `.vercel/output/config.json` carries a
    `cache-control: public, max-age=31536000, immutable` route for
    `/cesium/<version>/(.*)` ahead of the filesystem handle, and `vercel.json`
    carries the same value for `/cesium/(.*)`;
  - `functions/__server.func/index.mjs` is a non-trivial entrypoint with a
    default export;
  - the built function, booted with `srvx --prod --port 0` and `VERCEL=1`
    (static served from `static/`), answers `GET /` → 200 `text/html` with
    `<title>God's Eye View</title>` + `#gev-mount` and serves the
    `#community-btn` GitHub link from the client chunk the document references
    (the GEV shell is client-rendered, so the anchor lives in `/assets/*.js`);
    `cesium_versioned_document_base` requires the document to link
    `href="/cesium/<version>/Widgets/widgets.css"` (not the unversioned
    `/cesium/Widgets/widgets.css`) and a referenced client chunk to embed the
    versioned base URL;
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

Verified (1 Jan 2027, this checkout; built function served by `srvx` with
`VERCEL=1` — the same `.vercel/output` Vercel runs):

| Check | Result |
|---|---|
| `npm test` | **pass — 287 tests, 285 pass, 0 fail, 2 skipped** (195 scripts, 37 gev, 55 ts) |
| `npm run typecheck` / `npm run lint` | pass (0 errors, 0 warnings) |
| `npm run build` | pass; `.vercel/output` 65 MB (static + `__server.func` with 410 KB bundled connect-adapter) |
| `npm run check:deploy` (built `.vercel/output`, `VERCEL=1`) | **14/14 pass** — config routes ok, Cesium.js 6.0 MB + 110 Workers + 21.6 MiB bundle, entrypoint 33 KB, `GET /` 200 `text/html` `<title>God's Eye View</title>`, community link in `/assets/routes-*.js`, `/api/geocode` 400 / POST 405, `/api/firms` 200 `keyRequired:true`, no `.gev-cache`/`gev/.gev-logs`/output-tree writes; **negative proof**: empty `VERCEL_OUTPUT_DIR` → exit 1, 13 named failures |
| `npm run test:api -- --url http://127.0.0.1:8080` (dev) | **14/14 pass** |
| `npm run test:api` vs built function (`:8090`, `VERCEL=1`) | **14/14 pass** — OpenSky 9.7K states, adsb.lol 70, CelesTrak stations 11 TLEs, launches 28, Overpass 1 element, geocode "Tokyo, Japan", AIS 758 Digitraffic rows live, FIRMS `no_key` keyless state, TomTom `hasKey:false`, terrain 200, debug-log 204; **no writes to repo `.gev-cache`** (cache landed in `os.tmpdir()/gev-cache`) |
| `npm run test:browser` vs built function (`:8090`, `VERCEL=1`) | **13/13 pass** — desktop + mobile globe render, satellite basemap, keyless search Tokyo, aircraft/satellites/vessels layers, all six CelesTrak groups 200, no overflow, 0 page errors, 0 app console errors, no failed API requests |
| POST `/api/overpass` on built function | 200 JSON via kumi mirror (headers + body preserved after the adapter fix) |

Deploy unblock (Eddy): Vercel → team `kytosyns-projects` → Add New → Project →
import `Kytosyn/gods-eye-view-grok` (no paid add-ons, no env vars required,
`vercel.json` supplies install/build). Then re-run
`npm run test:api -- --url https://gods-eye-view-grok.vercel.app` and
`npm run test:browser -- --url https://gods-eye-view-grok.vercel.app`.

Residual deploy notes:
- **CelesTrak / Overpass from cold serverless instances.** CelesTrak per-IP
  throttles GP downloads for 2 h ("GP data has not updated since your last
  successful download" → 403); the UI's six constellation groups were all 200,
  but the bulk `active` group returned 403 on a cold cache from this host.
  `overpass-api.de`/`lz4` answer 406 to this host and kumi can exceed the
  proxy's 22 s timeout when cold (a warm retry succeeds). Consider CDN
  `s-maxage` caching or a bundled TLE fallback in Stage 5 Polish.
- `gev/vite.config.js` loads CCTV sources from
  `gev/config/cctv_sources.austin.json` by path; the file is not traced into
  the function bundle, so the deployed function falls back to `[]` (graceful)
  unless `CCTV_SOURCES_JSON` is set.
- ~~Platform-chrome decision (Grok branding injector, `/__grok/`, `AGENTS.md`,
  `PreviewHostBridge`)~~ **Resolved in CoS review cycle 1** (card t_75efc41f).
  The optional AISStream key for global AIS coverage remains open with Eddy.

Cesium asset caching, fixed on `bot/t_b5039610` (CoS review cycle 6 ask):

- **Problem (measured on production main `7990779`)** — every file in the
  21.6 MiB / 392-file Cesium tree (`/cesium/Cesium.js`,
  `/cesium/Workers/*`) answered `cache-control: public, max-age=0,
  must-revalidate`, while hashed app chunks (`/assets/*.js`) already carried
  `max-age=31536000, immutable`. Each page load revalidated up to 392 URLs and
  re-checked the 6 MB `Cesium.js`; a cold mobile client transferred the full
  ~22 MiB.
- **Version-pinned path** — `vite.config.ts` reads the Cesium version from
  `node_modules/cesium/package.json` (`scripts/cesium-version.mjs`, never a
  hand-copied literal), copies `node_modules/cesium/Build/Cesium` to
  `public/cesium/<version>/`, and prunes any other entry under `public/cesium`
  so a stale tree can never be emitted. `gev/src/cesiumBase.js` holds the
  `cesiumBasePath()` / `cesiumBaseUrl()` helpers and the build-injected
  `__GEV_CESIUM_VERSION__` / `__GEV_CESIUM_BASE_URL__` constants. A Cesium
  upgrade therefore changes every asset URL — an immutable cache can never
  serve a mixed old/new tree.
- **Consumers of the base URL** — `window.CESIUM_BASE_URL` in
  `gev/src/bootCache.js` + `gev/src/main.js`, the boot probe default and stall
  hint in `gev/src/bootDebugBar.js`, and the document head
  `<link rel="stylesheet" href=".../Widgets/widgets.css">` in
  `src/routes/__root.tsx`.
- **Header** — `vercel.json` `headers` for `/cesium/(.*)` and the Nitro
  `routeRules` entry `/cesium/<version>/**` both send
  `Cache-Control: public, max-age=31536000, immutable`; Nitro emits the rule
  into `.vercel/output/config.json` ahead of the filesystem handle, so the
  deployed build serves the tree with it (brotli/gzip negotiation unchanged).
  Dev parity: the Vite middleware in `cesiumAssetsPlugin()` sets the same
  header for the versioned prefix.
- **Assertions** — `scripts/api-smoke.mjs` `cesium_static_assets` reads the
  versioned base from the served `/` document, requests the versioned URLs and
  requires `max-age` ≥ 604800 on `Cesium.js` (reporting the measured header on
  failure); `scripts/check-deploy-artifact.mjs` adds
  `cesium_version_resolved`, `cesium_unversioned_path_absent`,
  `cesium_immutable_header_route` and `cesium_versioned_document_base`;
  `scripts/cesium-version-pin.test.mjs` (8 tests) guards the source rules
  build-free.
- **Verified on this checkout (built function via `srvx`, `VERCEL=1`)** —
  `GET /` links
  `href="/cesium/1.145.0/Widgets/widgets.css"` and `/assets/index-*.js` embeds
  `/cesium/1.145.0/`; `static/cesium` holds only the `1.145.0` directory
  (21.6 MiB, 392 files, 110 Workers) and the old `/cesium/Cesium.js` path is
  **404** on both dev (:8085) and the built function; `config.json` routes[0]
  is `/cesium/1.145.0/(.*)` →
  `public, max-age=31536000, immutable`; `npm run check:deploy` 18/18;
  `npm test` 338 tests, 334 pass, 0 fail, 4 skipped (197 scripts incl. the 8
  new guards, 86 gev, 55 ts); `npm run typecheck` / `npm run lint` clean;
  `npm run test:api` vs dev (:8085) **15/15** with
  `cesium_static_assets` PASS —
  `cache-control "public, max-age=31536000, immutable"`. Negative proof: the
  bare `srvx --static` port does not apply `config.json` header routes, so
  `test:api --url <srvx>` reports `cesium_static_assets FAIL … cache-control
  null (need max-age>=604800)` — the assertion is real. Production check
  (`curl -sI https://gods-eye-view-grok.vercel.app/cesium/1.145.0/Cesium.js`
  → 200 immutable; old path → 404) runs after the PR merges.
- 3D models under `public/models` and `/assets/*` keep their existing cache
  behaviour; this change only pins and marks the Cesium tree.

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
- Cesium static assets present in the deployed build under the version-pinned
  path (`public/cesium/<cesium-version>/` is copied from `node_modules` during
  build and served as `/cesium/<cesium-version>/` with
  `Cache-Control: public, max-age=31536000, immutable`; confirm on Vercel with
  `curl -sI https://gods-eye-view-grok.vercel.app/cesium/<version>/Cesium.js`).
- `startup.sh` (hardcoded `/workspace`) either fixed to be repo-relative or
  removed once Vercel is the deployment of record.
- `npm run check:deploy` passes on the built `.vercel/output` (CI step after
  `npm run build`) — config routes, Cesium bundle ≥ 20 MiB, SSR entrypoint, and
  the `GET /` + `/api/geocode` + `/api/firms` contract on the booted function
  with no runtime writes to the checkout or deployment tree.
- Every keyless upstream proxy mount is rate limited (CoS review cycle 2,
  card `t_ad7a76e6`) — see the table below.

#### Keyless proxy rate limits (card `t_ad7a76e6`)

`gev/src/data/keylessProxyGuard.js` holds `KEYLESS_PROXY_LIMITS` and
`guardKeylessProxy(mount, req, res, limiter)` (re-exported from
`gev/vite.config.js`), built on the same `makeRateLimiter` as the geocode /
Overpass / route proxies. Each mount is a fixed 60 s window: `max` requests per
viewer, `globalMax` across all viewers so one host cannot starve the rest. The
bucket key is `clientKey(req)` (`gev/src/data/proxyHttp.js`), which is
deployment-aware: on a deployed Vercel function (`VERCEL` set) it is the client
IP the platform writes at the edge — `x-vercel-forwarded-for`, then
`x-real-ip`, both overwritten by Vercel at its edge so a client cannot supply
them — because the socket peer there is the shared Vercel edge address for
every viewer, not the viewer. Everywhere else (Vite dev/preview, tests) the
socket peer address is the key, exactly as before, and `x-forwarded-for` is
never read (generic client-supplied header, and its left-most entry is
whatever the caller sent). With no usable platform header on Vercel the key
falls back to the socket address rather than a shared constant. Over-limit →
HTTP 429 `{"error":"rate limit exceeded"}` with `Retry-After: 10`
(the `/api/geocode` shape); under-limit behaviour and cache headers
(`X-OpenSky-Cache`, `x-tle-cache`, `X-ADS-B-Cache`, `X-GEV-Cache`) are
unchanged. On Vercel all invocations share the project's egress IPs, so these
limits protect the upstream quotas (OpenSky anonymous credits, CelesTrak GP
update window, adsb.lol, Digitraffic AIS, Re:Earth, GBFS, CCTV, Launch Library
2) for every viewer.

| Mount | Per viewer / 60 s | Global / 60 s | Upstream |
|---|---|---|---|
| `/api/opensky` | 60 | 180 | OpenSky `/states/all` (proxy credit governor still applies) |
| `/api/celestrak` | 60 | 300 | CelesTrak `gp.php` (6 h cache; update window respected) |
| `/api/launches` | 60 | 180 | Launch Library 2 |
| `/api/adsblol/mil` | 60 | 180 | adsb.lol `/v2/mil` |
| `/api/adsbdb` | 60 | 180 | adsbdb.com callsign/aircraft lookups |
| `/api/ais-live` | 60 | 180 | multi-source AIS: Open Waters (viewer region) + Digitraffic (Baltic, keyless) + Pelyr (opt-in) |
| `/api/terrain/heights` | 120 | 400 | Re:Earth point-height lookups |
| `/api/gbfs` | 60 | 180 | allowlisted GBFS feeds |
| `/api/cctv` | 60 | 180 | Caltrans / Austin / TfL camera sources + frames |
| `/api/opensky-track` | 60 | 180 | OpenSky `/tracks/all` (same credit bucket as `/api/opensky`) |
| `/api/adsblol/trace` | 60 | 180 | adsb.lol trace (same upstream as `/api/adsblol/mil`) |

The two track-backfill mounts are not in the original 9-mount ask but hit the
same credit-limited upstreams, so they carry the same limits rather than being
a bypass. CelesTrak is 60/min rather than the suggested 120/min (globalMax 300
keeps the suggested 5:1 ratio): a cold browser load fetches the six groups once
and the proxy caches them for 6 h, so 60/min is still generous, and it keeps
the 65-request acceptance loop (`seq 1 65`) tripping 429 at request 61. Tests:
`gev/src/data/keylessProxyGuard.test.mjs` (18 deterministic
tests — table, guard 429 shape, `globalMax` backstop, HTTP-level proof
against the real collected handlers for `/api/opensky`, `/api/celestrak`,
`/api/ais-live` plus every other listed mount, and the deployment-aware key:
`VERCEL=1` puts two viewers with different `x-real-ip` in different buckets
(viewer A's 61st → 429, viewer B still 200), gives 70 distinct viewers 70
buckets on one peer socket, keeps a viewer rotating `x-forwarded-for` in one
bucket, and leaves `VERCEL` unset identical to the socket-key behaviour).
Still unthrottled and out of this table: `/api/radio`
(radio-browser.info directory) and `/api/tomtom` (keyless, already under its
own daily budget governor).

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

## CoS review-cycle improvements (1 Jan 2027)

### Cycle 1 — chrome strip, geocode HTTP contract tests, deploy-artifact gate

Shipped as PR #3/#4/#5 (all merged): Grok App Builder chrome removed from build
and repo (`t_75efc41f`), the keyless `/api/geocode` proxy extracted into
`gev/src/data/geocodeProxy.js` + `proxyHttp.js` with 14 HTTP contract tests
(`t_06aeccd8`), and `scripts/check-deploy-artifact.mjs` wired into CI after
`npm run build` (`t_c2096f2c`).

### Cycle 2 — keyless public web-info search (`/api/wiki`), card `t_0ce51873`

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
  `GEOCODE_USER_AGENT` (`GodsEyeView/0.1 (+https://github.com/Kytosyn/gods-eye-view-grok)`).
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
  0.3° of 51.9, 4.48). `test:api` is now 15 checks.
- **Tests** — `gev/src/data/wikiSearch.test.mjs` (19 tests) and
  `gev/src/data/wikiProxy.test.mjs` (16 HTTP contract tests over a real
  `node:http` server with a stubbed upstream).

Verified (1 Jan 2027, this checkout; dev `:8083` + built Nitro function `:8094`,
`VERCEL=1`):

| Check | Result |
|---|---|
| `npm test` | **pass — 330 tests, 324 pass, 0 fail, 6 skipped** (189 scripts, 86 gev [was 51], 55 ts; baseline before this card 295 / 289 / 6) |
| `npm run typecheck` / `npm run lint` | pass (0 errors, 0 warnings) |
| `npm run build` | pass; `.vercel/output` re-emitted |
| `GET /api/wiki?q=Rotterdam&limit=3` (dev) | 200, provider `wikidata`, Q34370 Rotterdam 51.92, 4.48 + Q2680952 51.95, 4.4167 + Q105619817 info hit (`lat`/`lon` null); repeat request `X-Wiki-Cache: HIT` |
| `GET /api/wiki?q=Rotterdam` (built function via Nitro bridge) | 200 JSON with `content-type`, `cache-control: public, max-age=300`, `x-wiki-cache`; `?q=` → 400; POST → 405 |
| `?q=` → 400 `{error}`; `POST` → 405; sentence + emoji query → 200 `results: []`; 400-char `q` → 200 truncated to 160 | pass |
| `npm run test:api -- --url http://127.0.0.1:8083` (dev) | 14/15 — `api_wiki_keyless_search` PASS (`provider wikidata, rows 5, located Rotterdam @ 51.92,4.48`); only `cesium_static_assets` 404 (dev does not copy `public/cesium`) |
| `npm run test:api -- --url http://127.0.0.1:8094` (built function) | **15/15 pass** |

Note: Wikidata answers almost every English query, so the Wikipedia secondary
source is rarely reached live on the running server; its path is covered by the
unit tests. Wikipedia opensearch descriptions are often empty, so the REST
summary supplies them for the top 3 rows.

### Cycle 4 — auth de-platforming, card t_890dbbc4

The auth layer no longer carries the upstream platform's live-preview broker
scaffold; the public tree is neutral and fail-closed:

- **Removed** `src/lib/auth/preview.ts` (committed live-preview OAuth client
  secret and client id, the default issuer and the sandbox host allowlist) and
  every default that referenced it. The tree carries no secret, token or
  credential string. Note: the removed preview secret is still in older git
  history — revoke/rotate that preview client upstream if it is still live.
- **Fail-closed auth**: sign-in is configured only when `VITE_AUTH_ENABLED=true`
  **and** the deployer supplies `AUTH_ISSUER`, `AUTH_CLIENT_ID` and
  `AUTH_CLIENT_SECRET`. Missing any one leaves auth off (dev user, or
  fail-closed reject when `DATABASE_URL` is set). Predicate lives in
  `src/lib/auth/config.ts` and is mirrored by `scripts/check-auth-invariant.mjs`.
  The host sandbox allowlist and the sandbox-hostname client branch are gone;
  the dynamic baseURL trusts loopback hosts only, and the popup/bearer flow is
  keyed off being in an iframe instead of a hostname.
- **Neutral names**: providers are `google` / `x` (`AUTH_PROVIDERS`), session and
  bearer cookies/keys are `__Host-app-auth.*` / `app-auth.*`, the popup message
  source is `app-auth-popup`, the gate provider is `gate` and its account issuer
  is the resolved gate issuer or `AUTH_ISSUER` (no hardcoded platform issuer).
- **Build flag moved**: `app-env.json` (`{"VITE_AUTH_ENABLED":"false"}`) now sits
  at the repo root; the `.grok/` directory is no longer tracked and the
  `.gitignore` exception for it is gone.
- **Gate**: `scripts/brand-check.mjs` (`findPlatformMentions`) scans the repo
  outside `docs/` and attribution files for the removed platform auth tokens;
  `scripts/brand-check.test.mjs` asserts zero hits and unit-tests the scanner.

Verified (1 Jan 2027, card t_890dbbc4): `npm run typecheck`, `npm run lint`,
`npm run build`, `npm run check:deploy` (18/18) and `npm test` (352 tests, 348
pass, 4 skipped, 0 fail; build present so `built-chrome` ran 2/2) all pass;
`git grep -nE 'grok\.com|auth\.grok\.me|grok-sandbox|grok_preview|grok-auth|GROK_AUTH'`
matches only this ROADMAP history note.

## Current gaps (as of 2027-01-01)

1. **Docs (CoS review cycle 7, card `t_1c391c47`).** Root `README.md`,
   `docs/DATA_SOURCES.md` and `docs/ARCHITECTURE.md` added; stale `docs/*.md`
   pointers in code comments removed. Root `LICENSE` is in PR #17; CI
   (`.github/workflows/ci.yml`) is in the repo. `docs/superpowers/…` and
   `docs/plans/…` design-note paths cited in a few comments are upstream design
   notes and are not shipped in this repo.
2. ~~**`npm test` fails on a clean clone (16/195).**~~ **Fixed in Stage 2** —
   green on a clean clone: 338 tests, 332 pass, 0 fail, 6 skipped before a
   build (4 after `npm run build`).
3. ~~**Keyless search is broken.**~~ **Fixed in Stage 1** — `/api/geocode`
   (Nominatim → Photon → Overpass) + `/api/geocode/reverse`; search, annotation
   geocode and voice reverse-geocode fall back to it when no Google key is set.
4. ~~**Vessel / tanker tracking is dark keyless.**~~ **Fixed in Stage 1** —
   `/api/ais-live` serves Fintraffic Digitraffic open AIS (Baltic Sea) keyless
   and now aggregates Open Waters AIS (viewer region, `OPENWATERS_API_TOKEN`)
   and opt-in Pelyr on top of it. Keyless coverage stays Baltic-only; the Open
   Waters free plan is a bounded region (≤400 sq deg, default Singapore).
5. ~~**NASA FIRMS active fires dark keyless**~~ **Fixed in Stage 1** — HTTP 200
   `{error:'no_key', keyRequired:true}` keeps "KEY REQUIRED" in the UI without a
   console error.
6. **No Vercel project yet** — Stage 3 made the repo deploy-ready (`vercel.json`,
   serverless cache root, adapter fixes, `test:api`); creating the project in
   team `kytosyns-projects` is one dashboard import for Eddy (no Vercel
   credentials on this host).
7. ~~**Runtime-write assumptions.**~~ **Fixed in Stage 3** — disk caches
   redirect to `os.tmpdir()/gev-cache` on Vercel/Lambda (`GEV_CACHE_DIR`
   overrides), the realtime debug log no-ops on serverless, and `startup.sh` is
   repo-relative. `scripts/browser-smoke.mjs` (the inherited sandbox helper)
   still assumes `/workspace`; `scripts/globe-smoke.mjs` is the repo-runnable one.
8. ~~**Sandbox-harness artefacts committed**~~ **Fixed in CoS review cycle 1**
   (card t_75efc41f): `AGENTS.md`, the Grok branding injector, `public/__grok/`
   install chrome and `<PreviewHostBridge />` are removed; the head chrome is
   `scripts/pwa-chrome-plugin.mjs` + `scripts/pwa-chrome-shared.mjs` +
   `server/middleware/pwa-chrome.ts` serving `/manifest.webmanifest`.
9. **Repo-runnable browser QA still missing.** Stage 1 browser checks ran from
   Playwright in this session against dev :8080 and the built preview :8081,
   but the script lives outside the repo and `scripts/browser-smoke.mjs` still
   requires output paths under `/workspace` — Stage 2 adds one that runs from
   the repo.
10. **Two GEV unit tests not wired into `npm test`**
    (`gev/src/bootCache.test.mjs`, `gev/src/bootDebugBar.test.mjs`).
11. **Very large single-file sources** (`gev/vite.config.js` 7.7k lines,
    `gev/style.css` 261 KB): maintenance risk for the polish stage; no
    functional blocker today.

## Open decisions for Eddy

- Vessel tracking path: the keyless Fintraffic Digitraffic Baltic Sea feed is
  live (Stage 1). Global coverage still needs a free AISStream key (sign-up
  needs Eddy's OK) — or accept Baltic-only keyless coverage.
- ~~Public branding: on a public Kytosyn deployment, keep or remove the Grok App
  Builder chrome (branding pill, `/__grok/` install page, sandbox `AGENTS.md`)?~~
  **Resolved** (CoS review cycle 1, card t_75efc41f): removed — the product ships
  its own manifest, icons and head chrome.
- Optional operator keys: Google Maps (search/Place/Street View), Cesium ion
  (Bing photoreal), NASA FIRMS (fires), TomTom (traffic tiles) — which, if any,
  should the deployed site carry?
