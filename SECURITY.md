# Security policy

## Report a vulnerability privately

Use GitHub's private vulnerability reporting / security advisories on this
repository:

- Open the repository's **Security** tab and choose **Report a vulnerability**
  (direct link: <https://github.com/Kytosyn/gods-eye-view-grok/security/advisories/new>).
- The report is visible only to you and the maintainers. There is no email
  address, no sign-up with a third party and no other service to use.
- Do **not** open a public issue, discussion or pull request for a
  vulnerability, and never paste API keys, tokens, `.env` contents or personal
  data into a public issue or PR.
- If the **Report a vulnerability** button is not shown to you, open a plain
  issue with no technical detail asking a maintainer to open a private
  advisory, and wait for that advisory before sharing specifics.

A useful report says what and where (page URL, `/api/*` endpoint, layer), how to
reproduce it, what the impact is, and anything needed to confirm it (request and
response, console output). Please leave the details in the private advisory
thread and give the maintainers time to fix the issue before any public
disclosure.

## Scope

In scope:

- **The deployed site** — <https://gods-eye-view-grok.vercel.app> and its
  static assets (the globe app, the document shell, service worker/manifest).
- **The `/api/*` proxies** — the handlers defined in `gev/vite.config.js` and
  served in production through `server/middleware/gev-api.ts` and
  `gev/connect-adapter.mjs`. Examples: server-side request forgery or upstream
  abuse through a proxy, bypassing the per-viewer rate limits, cache poisoning
  or cache cross-talk, leaking a configured key or credential, injection into
  proxy responses, missing or wrong security headers.
- **The repository** — `Kytosyn/gods-eye-view-grok` code, build scripts,
  CI workflows and committed secrets (secret scanning with push protection is
  enabled on the repository).

Out of scope:

- Vulnerabilities in the third-party upstream services and data providers
  themselves (OpenSky, adsb.lol, adsbdb, Fintraffic Digitraffic, AISStream,
  CelesTrak, USGS, NASA FIRMS, Launch Library 2, Overpass / Nominatim / Photon,
  Wikidata, Wikipedia, Radio Browser, GBFS operators, TomTom, Re:Earth,
  Open-Meteo) — report those to the provider. Report here if our proxy exposes
  them in a way that is ours to fix.
- GitHub's own platform and GitHub Actions runner infrastructure.
- A keyed layer being unavailable when no key is configured: that is the
  supported keyless state (`KEY REQUIRED`), not a vulnerability.
- Labelled coverage limits (for example keyless AIS covers the Baltic Sea
  only), or vulnerabilities that only exist in a local build you modified,
  unless the affected code path is reachable on the deployed keyless site.

## Keys, tokens and secrets

- Never paste API keys, tokens or `.env` contents into a public issue,
  discussion or pull request.
- Keys belong in `.env` (gitignored) or the deployment's environment (Vercel
  environment variables). No API key is committed to this repository.
- If you spot a credential in the repository or its history, report it through
  the private advisory link above instead of quoting it publicly.

## Supported versions

The `main` branch is what is deployed; there are no versioned releases. Fixes
land on `main` and are deployed from there.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the local setup, gates and pull
request flow, [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for where the
proxies live and [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md) for the
upstreams and their licences.
