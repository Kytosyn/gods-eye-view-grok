#!/usr/bin/env node
/**
 * Repo-runnable API + static-asset smoke check for God's Eye View (Stage 3 —
 * Deploy). Verifies a running server — dev :8080, built preview :8081, or a
 * deployed Vercel URL — serves every public-data layer honestly:
 *
 *   1. the app document and the version-pinned Cesium static bundle
 *      (`/cesium/<cesium-version>/...`, cacheable for ≥ 1 week, shipped as
 *      `public, max-age=31536000, immutable`),
 *   2. OpenSky aircraft, adsb.lol military, CelesTrak satellites (TLE text),
 *      Launch Library 2 launches and the Overpass proxy → HTTP 200,
 *   3. keyless search (`/api/geocode?q=Tokyo`) → 200 with a Tokyo result,
 *      keyless encyclopedic search (`/api/wiki?q=Rotterdam`) → 200 Wikidata
 *      rows with a coordinate near Rotterdam,
 *   4. keyless vessels (`/api/ais-live`) → 200 Digitraffic rows (Baltic Sea),
 *      `/api/ais-live/track` answers an honest empty sample list,
 *   5. keyed feeds stay honest without keys: `/api/firms` 200 `keyRequired`,
 *      `/api/tomtom/status` `hasKey:false`,
 *   6. terrain heights respond 200, and the realtime debug-log endpoint
 *      accepts a POST (204) without needing a writable production filesystem.
 *   7. deploy identity: `GET /api/version` → 200 JSON `{name, commit, builtAt}`
 *      with `Cache-Control: no-store`; the printed commit is compared against
 *      `--expect-commit <sha>` or `GITHUB_SHA` (GitHub Actions) only — a plain
 *      local run reports the commit without failing on mismatch.
 *
 * Usage:
 *   node scripts/api-smoke.mjs [--url http://127.0.0.1:8080] [--out artifacts/api-smoke]
 *                              [--expect-commit <sha>]
 * Exit code 0 = all checks pass, 1 = at least one failed. Writes report.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shortCommit } from "../gev/src/data/versionInfo.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_URL = "http://127.0.0.1:8080";

function parseArgs(argv) {
  const args = { url: DEFAULT_URL, out: join(REPO_ROOT, "artifacts/api-smoke"), expectCommit: "", error: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--url" || key === "--out" || key === "--expect-commit") {
      const value = argv[i + 1];
      if (!value) {
        args.error = `${key} needs a value`;
        return args;
      }
      if (key === "--expect-commit") args.expectCommit = value;
      else args[key.slice(2)] = value;
      i++;
    } else {
      args.error = `unknown argument: ${key}`;
      return args;
    }
  }
  return args;
}

/**
 * Commit the deploy is expected to report, or null when the run is a plain
 * local smoke (report-only): an explicit `--expect-commit` wins, then
 * `GITHUB_SHA` when the script runs inside GitHub Actions.
 */
function resolveExpectCommit(args) {
  const explicit = String(args.expectCommit ?? "").trim();
  if (explicit) return explicit;
  const fromActions = String(process.env.GITHUB_SHA ?? "").trim();
  return fromActions || null;
}

async function request(baseUrl, path, { method = "GET", headers, body, timeoutMs = 60000 } = {}) {
  const started = Date.now();
  const res = await fetch(new URL(path, baseUrl), {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  const contentType = res.headers.get("content-type") || "";
  let json = null;
  if (contentType.includes("json") && text) {
    try {
      json = JSON.parse(text);
    } catch {
      // leave json null — the check reports the parse failure
    }
  }
  return {
    status: res.status,
    contentType,
    text,
    json,
    ms: Date.now() - started,
    cacheControl: res.headers.get("cache-control") || "",
    headers: res.headers,
  };
}

/**
 * The versioned Cesium tree must be cacheable for at least a week — the
 * deployment ships `public, max-age=31536000, immutable`; anything below a
 * week (today's `max-age=0` regression) means every page load revalidates the
 * 6 MB Cesium.js and up to 392 asset URLs.
 */
const CESIUM_MIN_MAX_AGE_S = 604800;

/** Each check returns { ok, detail, measured? }. */
function buildChecks(baseUrl, { expectCommit = null } = {}) {
  const overpassQuery = "data=" + encodeURIComponent(
    "[out:json][timeout:10];node(around:100,52.5200,13.4050)[\"amenity\"=\"cafe\"];out 1;",
  );

  return [
    {
      name: "app_document",
      async run() {
        const r = await request(baseUrl, "/", { timeoutMs: 30000 });
        const ok = r.status === 200 && r.contentType.includes("text/html") && /gev-mount|gods-eye-view|Cesium/i.test(r.text);
        return { ok, detail: `status ${r.status} ${r.contentType.split(";")[0]} ${r.text.length}B` };
      },
    },
    {
      name: "cesium_static_assets",
      async run() {
        // Cesium is served from a version-pinned directory (/cesium/<version>/)
        // so the whole tree can carry an immutable cache header. The version is
        // read from the served document (`/`) rather than assumed, so the check
        // works against dev, a preview build and production alike.
        const doc = await request(baseUrl, "/", { timeoutMs: 30000 });
        const versioned = /\/cesium\/([^/"'\s]+)\/Widgets\/widgets\.css/.exec(doc.text);
        if (!versioned) {
          return {
            ok: false,
            detail: `document (${doc.status}) has no versioned Cesium base — expected /cesium/<version>/Widgets/widgets.css`,
          };
        }
        const base = `/cesium/${versioned[1]}/`;
        const main = await request(baseUrl, `${base}Cesium.js`, { timeoutMs: 30000 });
        const worker = await request(baseUrl, `${base}Workers/createVerticesFromHeightmap.js`, { timeoutMs: 30000 });
        const maxAgeMatch = /max-age=(\d+)/i.exec(main.cacheControl);
        const maxAge = maxAgeMatch ? Number(maxAgeMatch[1]) : null;
        const cacheOk = maxAge !== null && maxAge >= CESIUM_MIN_MAX_AGE_S;
        const ok =
          main.status === 200 &&
          main.text.length > 1_000_000 &&
          worker.status === 200 &&
          worker.text.length > 0 &&
          cacheOk;
        return {
          ok,
          detail: `${base}Cesium.js ${main.status} ${main.text.length}B, cache-control ${JSON.stringify(
            main.cacheControl || null,
          )} (need max-age>=${CESIUM_MIN_MAX_AGE_S}), Workers ${worker.status} ${worker.text.length}B`,
          measured: { base, cacheControl: main.cacheControl || null, maxAge },
        };
      },
    },
    {
      name: "api_version",
      async run() {
        // Deploy identity: which commit the running build reports. The commit
        // is always printed; it only fails on mismatch when an expected commit
        // was supplied (--expect-commit or GITHUB_SHA inside GitHub Actions).
        const r = await request(baseUrl, "/api/version", { timeoutMs: 15000 });
        const payload = r.json ?? {};
        const shapeOk =
          typeof payload.name === "string" &&
          typeof payload.commit === "string" &&
          typeof payload.builtAt === "string";
        const noStore = /no-store/i.test(r.cacheControl);
        const expected = expectCommit ? shortCommit(expectCommit) : null;
        const measuredShort = shortCommit(payload.commit);
        const expectedOk = expected === null ? true : expected !== "unknown" && measuredShort === expected;
        const ok =
          r.status === 200 && r.contentType.includes("json") && shapeOk && noStore && expectedOk;
        return {
          ok,
          detail:
            `status ${r.status}, name ${JSON.stringify(payload.name ?? null)}, commit ${JSON.stringify(
              payload.commit ?? null,
            )}, builtAt ${JSON.stringify(payload.builtAt ?? null)}` +
            (expected === null
              ? ", no expected commit (report only)"
              : `, expected ${expected}${expectedOk ? "" : " MISMATCH"}`) +
            (noStore ? "" : ", cache-control is not no-store"),
          measured: {
            name: payload.name ?? null,
            commit: payload.commit ?? null,
            builtAt: payload.builtAt ?? null,
            expected,
            cacheControl: r.cacheControl || null,
          },
        };
      },
    },
    {
      name: "api_opensky_aircraft",
      async run() {
        const r = await request(baseUrl, "/api/opensky");
        const states = Array.isArray(r.json?.states) ? r.json.states.length : null;
        return { ok: r.status === 200 && states !== null, detail: `status ${r.status}, states ${states}`, measured: { states } };
      },
    },
    {
      name: "api_adsblol_military",
      async run() {
        const r = await request(baseUrl, "/api/adsblol/mil");
        const ac = Array.isArray(r.json?.ac) ? r.json.ac.length : null;
        return { ok: r.status === 200 && ac !== null, detail: `status ${r.status}, aircraft ${ac}`, measured: { aircraft: ac } };
      },
    },
    {
      name: "api_celestrak_satellites",
      async run() {
        // The globe loads the per-constellation groups (stations, gps-ops,
        // galileo, …) — check the `stations` group, not CelesTrak's bulk
        // `active` feed, which the UI never requests and CelesTrak throttles.
        const r = await request(baseUrl, "/api/celestrak/stations");
        const hasTle = /^1 /m.test(r.text);
        const lines = (r.text.match(/^1 /gm) || []).length;
        return { ok: r.status === 200 && hasTle, detail: `status ${r.status}, TLE lines ${lines}`, measured: { tleLines: lines } };
      },
    },
    {
      name: "api_launches",
      async run() {
        const r = await request(baseUrl, "/api/launches");
        const count = Array.isArray(r.json?.results) ? r.json.results.length : null;
        return { ok: r.status === 200 && count > 0, detail: `status ${r.status}, launches ${count}`, measured: { launches: count } };
      },
    },
    {
      name: "api_overpass",
      async run() {
        // Overpass mirrors are upstream-flaky from some hosts (406/504/timeout);
        // retry once before reporting failure so one cold mirror does not fail
        // the gate.
        let last = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          last = await request(baseUrl, "/api/overpass", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: overpassQuery,
            timeoutMs: 90000,
          });
          if (last.status === 200) break;
          await new Promise((r) => setTimeout(r, 3000));
        }
        const elements = Array.isArray(last.json?.elements) ? last.json.elements.length : null;
        return {
          ok: last.status === 200 && elements !== null,
          detail: `status ${last.status} ${last.contentType.split(";")[0]} ${last.text.length}B, elements ${elements}`,
          measured: { status: last.status, elements },
        };
      },
    },
    {
      name: "api_geocode_keyless_search",
      async run() {
        const r = await request(baseUrl, "/api/geocode?q=Tokyo", { timeoutMs: 45000 });
        const first = r.json?.results?.[0];
        const ok = r.status === 200 && !!first && /tokyo/i.test(`${first.label} ${first.primaryName}`);
        return {
          ok,
          detail: `status ${r.status}, provider ${r.json?.provider}, first ${JSON.stringify(first?.label ?? null)}`,
          measured: { provider: r.json?.provider ?? null, label: first?.label ?? null },
        };
      },
    },
    {
      name: "api_wiki_keyless_search",
      async run() {
        // Keyless encyclopedic search: Wikidata entity + P625 coordinate
        // (Wikipedia is the secondary source). Rotterdam is Q34370 at ~51.92,4.48.
        const r = await request(baseUrl, "/api/wiki?q=Rotterdam", { timeoutMs: 45000 });
        const rows = Array.isArray(r.json?.results) ? r.json.results : [];
        const located = rows.find(
          (row) => Number.isFinite(row?.lat) && Number.isFinite(row?.lon)
            && Math.abs(row.lat - 51.9) <= 0.3 && Math.abs(row.lon - 4.48) <= 0.3,
        );
        const ok = r.status === 200 && rows.length >= 1 && !!located;
        return {
          ok,
          detail: `status ${r.status}, provider ${r.json?.provider}, rows ${rows.length}, `
            + `located ${located ? `${located.title} @ ${located.lat.toFixed(2)},${located.lon.toFixed(2)}` : "none"}`,
          measured: {
            provider: r.json?.provider ?? null,
            rows: rows.length,
            lat: located?.lat ?? null,
            lon: located?.lon ?? null,
          },
        };
      },
    },
    {
      name: "api_ais_live_keyless_vessels",
      async run() {
        const r = await request(baseUrl, "/api/ais-live?maxRows=50", { timeoutMs: 60000 });
        const rows = Array.isArray(r.json?.rows) ? r.json.rows.length : null;
        const keyless = r.json?.source === "Digitraffic" || /Digitraffic/.test(String(r.json?.sourceLabel ?? ""));
        const status = r.json?.status ?? null;
        // Keyless deployment serves the public Digitraffic feed; an install
        // with AISSTREAM_API_KEY serves AISStream and must report a status too.
        const ok = r.status === 200 && rows !== null && (keyless ? /live|stale|down/.test(String(status)) : true);
        return {
          ok,
          detail: `status ${r.status}, rows ${rows}, source ${r.json?.source ?? null}, feed ${status}`,
          measured: { rows, source: r.json?.source ?? null, sourceLabel: r.json?.sourceLabel ?? null, status },
        };
      },
    },
    {
      name: "api_ais_track",
      async run() {
        const r = await request(baseUrl, "/api/ais-live/track?mmsi=230000000", { timeoutMs: 30000 });
        const samples = Array.isArray(r.json?.samples) ? r.json.samples.length : null;
        return { ok: r.status === 200 && samples !== null, detail: `status ${r.status}, samples ${samples}` };
      },
    },
    {
      name: "api_firms_honest_keyless",
      async run() {
        const r = await request(baseUrl, "/api/firms", { timeoutMs: 45000 });
        const honestKeyless = r.json?.keyRequired === true && r.json?.error === "no_key";
        const keyed = Array.isArray(r.json?.fires) && Array.isArray(r.json?.sources) && r.json?.keyRequired !== true;
        return {
          ok: r.status === 200 && (honestKeyless || keyed),
          detail: `status ${r.status}, ${honestKeyless ? "keyless KEY REQUIRED state" : `keyed, fires ${r.json?.fires?.length}`}`,
        };
      },
    },
    {
      name: "api_tomtom_status_honest",
      async run() {
        const r = await request(baseUrl, "/api/tomtom/status", { timeoutMs: 30000 });
        const hasKey = r.json?.hasKey;
        return { ok: r.status === 200 && typeof hasKey === "boolean", detail: `status ${r.status}, hasKey ${hasKey}` };
      },
    },
    {
      name: "api_terrain_heights",
      async run() {
        const r = await request(baseUrl, "/api/terrain/heights?points=13.405,52.52", { timeoutMs: 45000 });
        const first = r.json?.results?.[0];
        const ok = r.status === 200 && !!first && Number.isFinite(first.ellipsoid);
        return { ok, detail: `status ${r.status}, ellipsoid ${first?.ellipsoid ?? null}` };
      },
    },
    {
      name: "api_realtime_debug_log_writable",
      async run() {
        const r = await request(baseUrl, "/api/realtime/debug-log", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note: "api-smoke probe" }),
          timeoutMs: 15000,
        });
        return { ok: r.status === 204 || r.status === 200, detail: `status ${r.status}` };
      },
    },
  ];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`[api-smoke] ${args.error}`);
    process.exit(1);
  }
  let baseUrl = args.url;
  if (!/^https?:\/\//.test(baseUrl)) baseUrl = `http://${baseUrl}`;
  baseUrl = baseUrl.replace(/\/?$/, "/");

  const checks = buildChecks(baseUrl, { expectCommit: resolveExpectCommit(args) });
  const results = [];
  for (const check of checks) {
    try {
      const outcome = await check.run();
      results.push({ name: check.name, ...outcome });
      console.log(`[api-smoke] ${outcome.ok ? "PASS" : "FAIL"} ${check.name} — ${outcome.detail}`);
    } catch (err) {
      const detail = String(err?.message || err).slice(0, 300);
      results.push({ name: check.name, ok: false, detail });
      console.log(`[api-smoke] FAIL ${check.name} — ${detail}`);
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const report = {
    baseUrl,
    checkedAt: new Date().toISOString(),
    passed,
    failed,
    total: results.length,
    results,
  };
  mkdirSync(args.out, { recursive: true });
  const reportPath = join(args.out, "report.json");
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`[api-smoke] ${passed}/${results.length} passed${failed ? `, ${failed} failed` : ""} — report ${reportPath}`);
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.url === `file://${resolve(process.argv[1] ?? "")}`) {
  await main();
}
