#!/usr/bin/env node
/**
 * Refresh the bundled CelesTrak TLE fallback snapshot (CoS review cycle 3,
 * card t_fe0ce3de).
 *
 * CelesTrak throttles GP downloads per IP on a 2-hour window: a cold serverless
 * instance (empty ephemeral cache) sharing a throttled egress IP gets HTTP 403
 * "GP data has not updated since your last successful download". The proxy
 * (gev/src/data/celestrakProxy.js) then serves these committed snapshots with
 * `x-tle-cache: BUNDLED-FALLBACK` so the satellite layer still renders.
 *
 * Bundled groups: the six core CATALOG_GROUPS the globe loads —
 *   stations, visual, gps-ops, glo-ops, galileo, geo
 * Not bundled (too heavy to ship in the serverless function; their throttled
 * cold-instance response stays an honest 502):
 *   starlink (dense shell, ~1.7 MB live) and active (rocket-launch lookup, ~2.6 MB).
 *
 * Usage:
 *   npm run refresh:tle                       # refetch the six groups upstream
 *   npm run refresh:tle -- --from-dir <dir>   # rebuild from local tle_<group>.txt
 *                                             # / <group>.tle captures (offline)
 *
 * Writes (deterministic, commit them all):
 *   gev/src/data/tleFallback/<group>.tle      raw TLE text (LF line endings)
 *   gev/src/data/tleFallback/snapshot.json     source URL, fetched_at, per-group
 *                                              count / bytes / epoch / sha256
 *   gev/src/data/tleFallbackBundle.js          generated JS module the proxy
 *                                              imports (Nitro bundles it into
 *                                              the deployed function)
 *
 * On any upstream failure the script exits 1 without touching existing files.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { userAgent } from "../gev/src/data/outboundIdentity.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TLE_DIR = path.join(REPO_ROOT, "gev/src/data/tleFallback");
const BUNDLE_PATH = path.join(REPO_ROOT, "gev/src/data/tleFallbackBundle.js");

export const FALLBACK_GROUPS = ["stations", "visual", "gps-ops", "glo-ops", "galileo", "geo"];
export const NOT_BUNDLED_GROUPS = ["starlink", "active"];
const SOURCE_BASE = "https://celestrak.org/NORAD/elements/gp.php";
const SOURCE_PATTERN = `${SOURCE_BASE}?GROUP=<group>&FORMAT=tle`;
const USER_AGENT = userAgent("celestrak-proxy");
const FETCH_TIMEOUT_MS = 25_000;
const BETWEEN_REQUESTS_MS = 1_000;

function parseArgs(argv) {
  const args = { fromDir: null, error: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--from-dir") {
      const value = argv[i + 1];
      if (!value) {
        args.error = "--from-dir needs a directory";
        return args;
      }
      args.fromDir = path.resolve(value);
      i++;
    } else {
      args.error = `unknown argument: ${key}`;
      return args;
    }
  }
  return args;
}

/** Normalize CRLF/CR to LF and guarantee one trailing newline. */
function normalizeTle(body) {
  return `${String(body).replace(/\r\n?/g, "\n").trimEnd()}\n`;
}

/** TLE epoch (line-1 columns 19-32, YYDDD.DDDDDDDD) → epoch ms (UTC). */
export function parseTleEpochMs(line1) {
  const field = String(line1).slice(18, 32).trim();
  const match = /^(\d{2})(\d{3}\.\d+)$/.exec(field);
  if (!match) return NaN;
  const yy = Number(match[1]);
  const doy = Number(match[2]);
  if (!Number.isFinite(doy) || doy < 1 || doy >= 367) return NaN;
  const year = yy >= 57 ? 1900 + yy : 2000 + yy;
  const ms = Date.UTC(year, 0, 1) + (doy - 1) * 86_400_000;
  // TLE epoch precision is ~0.86 ms; round to the nearest second so the
  // snapshot metadata is stable across regenerations.
  return Math.round(ms / 1000) * 1000;
}

/**
 * Parse a TLE body: count of objects (`^1 ` lines), earliest/latest epoch, sha256.
 * Throws when the body has no TLE lines (an upstream error page parses to zero).
 */
export function summarizeTle(rawBody) {
  const body = normalizeTle(rawBody);
  const lines = body.split("\n");
  let count = 0;
  let minEpochMs = Infinity;
  let maxEpochMs = -Infinity;
  for (const line of lines) {
    if (!line.startsWith("1 ")) continue;
    const epoch = parseTleEpochMs(line);
    if (!Number.isFinite(epoch)) continue;
    count += 1;
    if (epoch < minEpochMs) minEpochMs = epoch;
    if (epoch > maxEpochMs) maxEpochMs = epoch;
  }
  if (count === 0) throw new Error("no TLE lines in response");
  return {
    body,
    count,
    bytes: Buffer.byteLength(body, "utf8"),
    minEpoch: new Date(minEpochMs).toISOString(),
    maxEpoch: new Date(maxEpochMs).toISOString(),
    sha256: crypto.createHash("sha256").update(body, "utf8").digest("hex"),
  };
}

async function fetchGroup(group) {
  const url = new URL(SOURCE_BASE);
  url.searchParams.set("GROUP", group);
  url.searchParams.set("FORMAT", "tle");
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "User-Agent": USER_AGENT },
  });
  const text = await res.text();
  if (!res.ok) {
    const detail = text.replace(/\s+/g, " ").trim().slice(0, 240);
    throw new Error(`GROUP=${group} upstream HTTP ${res.status}: ${detail || "(empty body)"}`);
  }
  return text;
}

async function readFromDir(dir, group) {
  for (const name of [`${group}.tle`, `tle_${group}.txt`]) {
    const file = path.join(dir, name);
    try {
      return await fs.readFile(file, "utf8");
    } catch { /* try next name */ }
  }
  throw new Error(`no local capture for ${group} in ${dir} (looked for ${group}.tle and tle_${group}.txt)`);
}

function renderBundle(snapshot, bodies) {
  const lines = [
    "// @ts-nocheck",
    "// GENERATED FILE — do not edit by hand.",
    "// Run `npm run refresh:tle` (scripts/refresh-tle-fallback.mjs) to refetch the",
    "// six core CelesTrak groups and rewrite this module plus the raw snapshot in",
    "// ./tleFallback/ (<group>.tle and snapshot.json).",
    "//",
    "// The proxy (gev/src/data/celestrakProxy.js) imports this module because the",
    "// deployed Nitro/Vercel function bundles JS imports, not loose source files.",
    "// gev/src/data/tleFallback.test.mjs asserts this module, snapshot.json and the",
    "// .tle files stay byte-identical.",
    `export const TLE_FALLBACK_SNAPSHOT = ${JSON.stringify(snapshot, null, 2)};`,
    "",
    "export const TLE_FALLBACK_TLES = {",
  ];
  for (const group of Object.keys(bodies)) {
    lines.push(`  ${JSON.stringify(group)}: ${JSON.stringify(bodies[group])},`);
  }
  lines.push("};", "");
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`refresh-tle-fallback: ${args.error}`);
    process.exit(1);
  }

  const bodies = {};
  const groups = {};
  for (let i = 0; i < FALLBACK_GROUPS.length; i++) {
    const group = FALLBACK_GROUPS[i];
    if (args.fromDir) {
      bodies[group] = await readFromDir(args.fromDir, group);
    } else {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, BETWEEN_REQUESTS_MS));
      bodies[group] = await fetchGroup(group);
    }
    const summary = summarizeTle(bodies[group]);
    bodies[group] = summary.body;
    groups[group] = {
      file: `${group}.tle`,
      count: summary.count,
      bytes: summary.bytes,
      min_epoch: summary.minEpoch,
      max_epoch: summary.maxEpoch,
      sha256: summary.sha256,
    };
    console.log(
      `[refresh-tle] ${group}: ${summary.count} TLEs, ${summary.bytes} bytes, min epoch ${summary.minEpoch}`
    );
  }

  const snapshot = {
    source: SOURCE_PATTERN,
    generated_by: "scripts/refresh-tle-fallback.mjs (npm run refresh:tle)",
    fetched_at: new Date().toISOString(),
    groups,
    total_count: Object.values(groups).reduce((sum, g) => sum + g.count, 0),
    total_bytes: Object.values(groups).reduce((sum, g) => sum + g.bytes, 0),
    bundled_groups: FALLBACK_GROUPS,
    not_bundled: NOT_BUNDLED_GROUPS,
  };

  await fs.mkdir(TLE_DIR, { recursive: true });
  for (const group of FALLBACK_GROUPS) {
    await fs.writeFile(path.join(TLE_DIR, `${group}.tle`), bodies[group], "utf8");
  }
  await fs.writeFile(path.join(TLE_DIR, "snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  await fs.writeFile(BUNDLE_PATH, renderBundle(snapshot, bodies), "utf8");
  console.log(
    `[refresh-tle] wrote ${FALLBACK_GROUPS.length} groups, ${snapshot.total_count} TLEs, `
      + `${snapshot.total_bytes} bytes → ${path.relative(REPO_ROOT, TLE_DIR)} + tleFallbackBundle.js `
      + `(fetched_at ${snapshot.fetched_at}; not bundled: ${NOT_BUNDLED_GROUPS.join(", ")})`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[refresh-tle] FAILED: ${err?.message || err}`);
    process.exit(1);
  });
}
