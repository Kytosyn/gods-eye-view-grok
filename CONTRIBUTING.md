# Contributing to God's Eye View

Thanks for helping. God's Eye View is a public, open-source-intelligence globe
built from public data sources only. Issues are open on
[Kytosyn/gods-eye-view-grok](https://github.com/Kytosyn/gods-eye-view-grok/issues);
bug and feature forms live in
[`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE).

## The mandate

Every change should serve one of the mandate clauses:

- an open community (issues, docs, licence, contribution flow);
- open search across public web information (`/api/geocode`, `/api/wiki`, the
  regional brief);
- satellite view (CesiumJS globe, satellite imagery, orbital objects);
- public aircraft tracking (civil OpenSky, military adsb.lol);
- tanker / ship tracking (AIS, keyless Baltic Sea or keyed global).

Public data sources only — no paid feeds, no scraped private data. The verified
status of each area is tracked in [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Run it locally on a clean clone

Requires Node.js 22+ and npm. No API keys are needed: keyed layers show an
honest unavailable state (`KEY REQUIRED`) instead of failing.

```bash
git clone https://github.com/Kytosyn/gods-eye-view-grok.git
cd gods-eye-view-grok
npm ci               # ~496 packages
npm run dev          # http://localhost:8080
```

Built output (the same `.vercel/output` that Vercel serves):

```bash
npm run build        # emits .vercel/output; no DATABASE_URL needed
npm run preview      # built output on http://127.0.0.1:8081
```

Optional keys (`GOOGLE_MAPS_API_KEY`, `FIRMS_MAP_KEY`, `AISSTREAM_API_KEY`,
`TOMTOM_API_KEY`, OpenSky credentials, `OPENAI_API_KEY`) go in `.env` (gitignored)
or the deployment environment; the full table is in [`README.md`](README.md#optional-keys).
Never commit `.env` or any key.

## Gates — what each one covers

| Command | What it covers |
|---|---|
| `npm run typecheck` | `tsc --noEmit` over the TypeScript host shell (`src/`, `server/`, `vite.config.ts`) |
| `npm run lint` | ESLint over the whole repo, including `scripts/` |
| `npm test` | Unit tests: `scripts/`, `gev/src/`, and the TypeScript tests |
| `npm run build` | Vite + Nitro production build into `.vercel/output` (also copies the version-pinned Cesium bundle) |
| `npm run check:deploy` | Deterministic assertions on the built `.vercel/output`, including booting the real serverless function and calling `/api/*` |
| `npm run test:api [-- --url <base>]` | Served-endpoint checks against a running server: app document, Cesium assets, `/api/*` proxies and their honest keyless states. Defaults to the dev server; `--url http://127.0.0.1:8081` checks a local build, `--url https://gods-eye-view-grok.vercel.app` checks production |
| `npm run test:browser [-- --url <base>]` | Playwright globe smoke against a running server: render, layer toggles, location search, mobile layout, no console/page errors and no failed API requests |
| `node scripts/brand-check.mjs` | Share/metadata assets contain no de-platformed branding strings (`ok: true`, 0 warnings) |

Notes:

- Run `npm run build` **before** `npm test` and `npm run check:deploy`: two
  deploy-artifact tests need `.vercel/output` and skip without it, and
  `check:deploy` reads the build output.
- `test:api` needs a running server (`npm run dev` on `:8080`, or
  `npm run preview` on `:8081`). `test:browser` needs Chromium — install it
  with `npx playwright install chromium`, or point `GEV_CHROMIUM_EXECUTABLE` at
  an existing browser binary.
- Run the unit suite with no keys in your shell
  (`env -u FIRMS_MAP_KEY npm test`): the keyless FIRMS adapter test asserts the
  no-key response, so a key exported in your shell makes it call NASA instead.

## Branch and pull request flow

1. Branch off `main`, never commit directly to it. Repository automation uses
   `bot/<card-id>` branches; as a hand contributor any descriptive name based on
   `main` works (`feat/military-layer`, `fix/ais-coverage-label`).
2. Make the change, run the gates above, and scan your diff for secrets before
   pushing (this repository is public; secret scanning with push protection is
   on). Never commit `.env` files, API keys, tokens, databases or unreviewed
   files.
3. Push the branch and open a pull request against `main`:
   `gh pr create --base main --head <branch>`. One focused change per PR.
4. CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the
   `verify` job on every pull request: `npm ci` → `typecheck` → `lint` →
   `build` → `check:deploy` → `npm test`. `verify` must be green on the head
   commit before merge.
5. Never force-push a branch; push follow-up commits instead. A maintainer
   merges the PR.

## What a good bug report contains

Please check the issue templates first
([bug report](.github/ISSUE_TEMPLATE/bug_report.yml)). A useful report has:

- **the layer or endpoint** affected (for example the aircraft layer, or
  `/api/opensky?lat=52.52&lon=13.40`) — the bug form lists every layer;
- **expected vs actual**: what you expected to see and what you saw instead,
  including any exact error text;
- **browser and device** (browser version, OS, desktop or mobile);
- **console errors and failed requests** — open DevTools → Console and Network
  and paste the exact message or the failing request URL and status;
- **a screenshot or recording** when the problem is visual.

Never paste API keys, tokens or `.env` contents into an issue. For a suspected
vulnerability, do not open a public issue — follow [`SECURITY.md`](SECURITY.md).

## Proposing a layer or feature

Use the [feature request form](.github/ISSUE_TEMPLATE/feature_request.yml) and
state which mandate clause it serves and which public data source it would use
(name, URL, licence/attribution, and whether it needs a key).

Expectations for a new layer:

- **Public source only, and the source keeps its own licence.** The MIT code
  licence does not cover third-party data: ODbL 1.0 requires the OpenStreetMap
  attribution, CC BY 4.0 / CC BY-SA 4.0 require credit, TeleGeography cable
  data is CC BY-NC-SA 3.0 (non-commercial) and must stay labelled. Add every
  new source to [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md), to the in-app
  credit list (`gev/src/data/dataCredits.js`) and to the layer table in
  [`docs/ROADMAP.md`](docs/ROADMAP.md#data-sources-public-only).
- **Keyless by default.** A layer without a configured key must degrade
  honestly (a labelled unavailable state such as `KEY REQUIRED`, HTTP 200 where
  the UI expects a state) rather than fail silently or log console errors.
- **Honest coverage.** Regional limits are labelled in the layer panel (for
  example keyless AIS covers the Baltic Sea only); never present partial
  coverage as global.
- **Attribution.** Every source shows its credit in the in-app data attribution
  lightbox.

Module layout and where proxies live are described in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Security

Report vulnerabilities privately through GitHub's private vulnerability
reporting on this repository — see [`SECURITY.md`](SECURITY.md). Never paste
API keys, tokens or `.env` contents into a public issue, discussion or PR.

## Code licence

MIT. The upstream God's Eye View licence text is kept at
[`gev/LICENSE`](gev/LICENSE); third-party data keeps its own licence as listed
in [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).
