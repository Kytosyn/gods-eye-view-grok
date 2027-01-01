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
 *
 * Usage:
 *   node scripts/api-smoke.mjs [--url http://127.0.0.1:8080] [--out artifacts/api-smoke]
 * Exit code 0 = no opaque failure (a labelled upstream outage prints DEGRADED
 * and is counted separately), 1 = at least one FAIL. Writes report.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyOpenSkyAircraft, summarizeSmokeResults } from "./api-smoke-rules.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_URL = "http://127.0.0.1:8080";

function parseArgs(argv) {
  const args = { url: DEFAULT_URL, out: join(REPO_ROOT, "artifacts/api-smoke"), error: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--url" || key === "--out") {
      const value = argv[i + 1];
      if (!value) {
        args.error = `${key} needs a value`;
        return args;
      }
      args[key.slice(2)] = value;
      i++;
    } else {
      args.error = `unknown argument: ${key}`;
      return args;
    }
  }
  return args;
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
    // `cacheControl` is what the Cesium version-pin check reads; `headers` is a
    // plain lowercase map so `api-smoke-rules.mjs` (classifyOpenSkyAircraft) can
    // read X-Flight-Source / X-Flight-Degraded / Retry-After case-insensitively.
    cacheControl: res.headers.get("cache-control") || "",
    headers: Object.fromEntries(res.headers.entries()),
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
function buildChecks(baseUrl) {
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
      name: "api_opensky_aircraft",
      async run() {
        // Send a view anchor exactly like the browser does (flights.js
        // _flightApiUrl). If OpenSky stalls from this egress, the proxy answers
        // with the labelled 250 nm adsb.lol regional snapshot (200,
        // X-Flight-Source: adsb.lol) or an explicitly labelled degraded 503
        // {degraded:true} + Retry-After — both reported by state, not as an
        // opaque error.
        const r = await request(baseUrl, "/api/opensky?lat=52.5200&lon=13.4050");
        return classifyOpenSkyAircraft(r);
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
      name: "api_ais_live_sources_honest",
      async run() {
        // Multi-source contract (Vercel production): each source reports its
        // real status/rowCount and the combined label never names a source
        // that is neither live nor carrying rows. The combined `attribution`
        // uses the same rule: credits name only contributing sources, so a
        // disabled source (e.g. Pelyr) is never credited in the combined
        // string while its per-source `sources[].attribution` stays intact.
        // Open Waters must actually deliver vessels when it reports live.
        const r = await request(baseUrl, "/api/ais-live?maxRows=50&lat=1.29&lon=103.85", { timeoutMs: 60000 });
        if (r.status !== 200 || !r.json) {
          return { ok: false, detail: `status ${r.status}, non-JSON or no body` };
        }
        const sources = Array.isArray(r.json.sources) ? r.json.sources : null;
        const label = String(r.json.sourceLabel ?? "");
        if (!sources) {
          // Keyless deployment: Digitraffic alone, no sources[] contract.
          const ok = r.json.coverage?.keyless === true && /Digitraffic/.test(label);
          return {
            ok,
            detail: `keyless deployment, sourceLabel ${JSON.stringify(label)}, coverage ${JSON.stringify(r.json.coverage?.region ?? null)}`,
            measured: { keyless: true, sourceLabel: label },
          };
        }
        const problems = [];
        const summary = [];
        for (const source of sources) {
          const status = typeof source?.status === "string" ? source.status : "";
          const rowCount = Number(source?.rowCount) || 0;
          summary.push(`${source?.id}=${status || "?"}/${rowCount}`);
          if (!status) problems.push(`${source?.id}: missing status`);
        }
        const contributing = sources.filter((source) => Number(source?.rowCount) > 0 || source?.status === "live");
        if (contributing.length > 0) {
          const expected = contributing.map((source) => String(source?.label ?? "")).join(" + ");
          if (label !== expected) problems.push(`sourceLabel ${JSON.stringify(label)} != contributing ${JSON.stringify(expected)}`);
          for (const source of sources) {
            if (contributing.includes(source)) continue;
            const sourceLabel = String(source?.label ?? "");
            if (sourceLabel && label.includes(sourceLabel)) {
              problems.push(`${source?.id} (${source?.status}, ${Number(source?.rowCount) || 0} rows) still in sourceLabel`);
            }
          }
        }
        const ow = sources.find((source) => source.id === "openwaters");
        if (ow && ow.status === "live" && !(Number(ow.rowCount) > 0)) {
          problems.push("openwaters reports live with 0 rows");
        }
        const combinedAttribution = typeof r.json.attribution === "string" ? r.json.attribution : "";
        if (typeof r.json.attribution !== "string") problems.push("top-level attribution missing");
        for (const source of sources) {
          const own = String(source?.attribution ?? "");
          if (!own) continue;
          const contributes = contributing.includes(source);
          if (contributes && !combinedAttribution.includes(own)) {
            problems.push(`${source?.id} credit missing from combined attribution`);
          }
          if (!contributes && combinedAttribution.includes(own)) {
            problems.push(`${source?.id} (${source?.status}, ${Number(source?.rowCount) || 0} rows) still credited in combined attribution`);
          }
        }
        return {
          ok: problems.length === 0,
          detail: `status ${r.status}, ${summary.join(", ")}, sourceLabel ${JSON.stringify(label)}, combined attribution ${JSON.stringify(combinedAttribution.slice(0, 120))}${combinedAttribution.length > 120 ? "…" : ""}${problems.length ? ` — ${problems.join("; ")}` : ""}`,
          measured: {
            sourceLabel: label,
            attribution: combinedAttribution,
            sources: sources.map((source) => ({
              id: source?.id ?? null,
              status: source?.status ?? null,
              rowCount: Number(source?.rowCount) || 0,
            })),
          },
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

  const checks = buildChecks(baseUrl);
  const results = [];
  for (const check of checks) {
    try {
      const outcome = await check.run();
      const state = outcome.state || (outcome.ok ? "live" : "error");
      results.push({ name: check.name, state, ...outcome });
      const label = outcome.ok ? "PASS" : (state === "upstream-unavailable" ? "DEGRADED" : "FAIL");
      console.log(`[api-smoke] ${label} ${check.name} — ${outcome.detail}`);
    } catch (err) {
      const detail = String(err?.message || err).slice(0, 300);
      results.push({ name: check.name, state: "error", ok: false, detail });
      console.log(`[api-smoke] FAIL ${check.name} — ${detail}`);
    }
  }

  const { passed, degraded, failed } = summarizeSmokeResults(results);
  const report = {
    baseUrl,
    checkedAt: new Date().toISOString(),
    passed,
    degraded,
    failed,
    total: results.length,
    results,
  };
  mkdirSync(args.out, { recursive: true });
  const reportPath = join(args.out, "report.json");
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  if (degraded) {
    const names = results.filter((r) => !r.ok && r.state === "upstream-unavailable").map((r) => r.name);
    console.log(`[api-smoke] DEGRADED: ${degraded} labelled upstream outage(s) — ${names.join(", ")} (reported state, not an app failure)`);
  }
  console.log(`[api-smoke] ${passed}/${results.length} passed${degraded ? `, ${degraded} degraded` : ""}${failed ? `, ${failed} failed` : ""} — report ${reportPath}`);
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.url === `file://${resolve(process.argv[1] ?? "")}`) {
  await main();
}
