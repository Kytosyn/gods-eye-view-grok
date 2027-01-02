#!/usr/bin/env node
/**
 * Deterministic deploy-artifact check for God's Eye View (Stage 3 — Deploy).
 *
 * Asserts what Vercel will actually serve from `.vercel/output`, with no
 * external network call and no running dev server:
 *
 *   1. `.vercel/output/config.json` parses, routes `/assets/*` through the
 *      `filesystem` handle, and sends `/(.*)` to the `/__server` function,
 *   2. the Cesium static bundle is in the output under its version-pinned
 *      directory — `static/cesium/<cesium-version>/Cesium.js`, a non-empty
 *      `static/cesium/<cesium-version>/Workers/`, and ≥ 20 MiB under it — with
 *      no bare `static/cesium/Cesium.js`, plus a `cache-control` header route
 *      for `/cesium/<cesium-version>/(.*)` (`public, max-age=31536000,
 *      immutable`) ahead of the filesystem handle, and the same rule in
 *      `vercel.json` for `/cesium/(.*)`,
 *   3. `functions/__server.func/index.mjs` is a real SSR entrypoint,
 *   4. the built function itself — booted with `srvx` on an ephemeral port and
 *      `VERCEL=1`, the same output Vercel runs — answers:
 *        - `GET /` → 200 text/html, `<title>God's Eye View</title>` and
 *          `#gev-mount`; the document links `/cesium/<cesium-version>/Widgets/widgets.css`
 *          and the referenced client chunks carry the same versioned base;
 *          the `#community-btn` GitHub link is served from the client chunk the
 *          document references (the GEV shell is client rendered, so the anchor
 *          lives in `/assets/*.js`, not the SSR HTML),
 *        - `GET /api/geocode` (no `q`) → 400 JSON,
 *        - `POST /api/geocode` → 405 JSON,
 *        - `GET /api/firms` keyless → 200 JSON with `keyRequired: true`,
 *        - every one of those responses (`GET /`, `GET /manifest.webmanifest`,
 *          `/api/firms`, `/api/geocode` 400) carries the baseline security
 *          header set (`X-Content-Type-Options: nosniff`,
 *          `Referrer-Policy: strict-origin-when-cross-origin`,
 *          `X-Frame-Options: SAMEORIGIN`,
 *          `Permissions-Policy: camera=(), microphone=(), geolocation=(self)`),
 *          and `vercel.json` declares the same header set for the filesystem
 *          handle (static assets never reach Nitro),
 *   5. those requests wrote nothing into the repo checkout (no `.gev-cache/`,
 *      no `gev/.gev-logs/`) and nothing into the deployment tree, and the
 *      `VERCEL=1` cache root resolves outside the checkout.
 *
 * Usage:
 *   node scripts/check-deploy-artifact.mjs [--out artifacts/deploy-artifact]
 *   VERCEL_OUTPUT_DIR=/path/to/.vercel/output node scripts/check-deploy-artifact.mjs
 *
 * Exit code 0 = every assertion passed, 1 = at least one failed (each failed
 * assertion is printed and listed on the last line). Writes `report.json`
 * into `--out`.
 */
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readCesiumVersion } from "./cesium-version.mjs";
import { cesiumBasePath, cesiumBaseUrl } from "../gev/src/cesiumBase.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = join(REPO_ROOT, "artifacts/deploy-artifact");
const CESIUM_MIN_BYTES = 20 * 1024 * 1024;
const CESIUM_JS_MIN_BYTES = 1_000_000;
const ENTRY_MIN_BYTES = 4096;
const COMMUNITY_URL = "https://github.com/Kytosyn/gods-eye-view-grok";
const TITLE = "God's Eye View";
/** Baseline response headers — must match server/middleware/00-security-headers.ts and vercel.json. */
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "camera=(), microphone=(), geolocation=(self)",
};

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT, error: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--out") {
      const value = argv[i + 1];
      if (!value) {
        args.error = "--out needs a value";
        return args;
      }
      args.out = resolve(value);
      i++;
    } else {
      args.error = `unknown argument: ${key}`;
      return args;
    }
  }
  return args;
}

function statOrNull(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function fileSize(path) {
  const st = statOrNull(path);
  return st && st.isFile() ? st.size : null;
}

/** Repo-relative path for messages; absolute when the path is outside the checkout. */
function displayPath(path) {
  const rel = relative(REPO_ROOT, path);
  return rel.startsWith("..") ? path : rel;
}

/** Recursive file count + byte total under `root`; null when it is missing. */
function dirStats(root) {
  if (!statOrNull(root)) return null;
  let files = 0;
  let bytes = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const st = statOrNull(full);
      if (!st) continue;
      if (st.isDirectory()) stack.push(full);
      else {
        files++;
        if (st.isFile()) bytes += st.size;
      }
    }
  }
  return { files, bytes };
}

/** { exists, entries: { relPath: "kind|size|mtimeMs" } } for write detection. */
function snapshotTree(root) {
  if (!statOrNull(root)) return { exists: false, entries: {} };
  const entries = {};
  const stack = [[root, ""]];
  while (stack.length) {
    const [dir, rel] = stack.pop();
    let children;
    try {
      children = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      const full = join(dir, child.name);
      const relPath = rel ? `${rel}/${child.name}` : child.name;
      const st = statOrNull(full);
      if (!st) continue;
      const kind = st.isDirectory() ? "d" : st.isFile() ? "f" : "l";
      entries[relPath] = `${kind}|${st.size}|${Math.round(st.mtimeMs)}`;
      if (st.isDirectory()) stack.push([full, relPath]);
    }
  }
  return { exists: true, entries };
}

function diffSnapshots(before, after) {
  const changes = [];
  if (before.exists !== after.exists) {
    changes.push(after.exists ? "directory created" : "directory removed");
  }
  for (const [rel, sig] of Object.entries(after.entries)) {
    if (!(rel in before.entries)) changes.push(`new ${rel}`);
    else if (before.entries[rel] !== sig) changes.push(`changed ${rel}`);
  }
  for (const rel of Object.keys(before.entries)) {
    if (!(rel in after.entries)) changes.push(`removed ${rel}`);
  }
  return changes;
}

function writeWatch(outputRoot) {
  return {
    repoCache: snapshotTree(join(REPO_ROOT, ".gev-cache")),
    repoLogs: snapshotTree(join(REPO_ROOT, "gev/.gev-logs")),
    outputTree: snapshotTree(outputRoot),
  };
}

function diffWriteWatch(before, after) {
  const changes = [];
  for (const label of ["repoCache", "repoLogs", "outputTree"]) {
    for (const change of diffSnapshots(before[label], after[label])) changes.push(`${label}: ${change}`);
  }
  return changes;
}

function describeDir(snapshot) {
  if (!snapshot.exists) return "absent";
  return `${Object.keys(snapshot.entries).length} entries unchanged`;
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, name) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name],
    );
}

function htmlTitle(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? decodeHtmlEntities(match[1]).trim() : null;
}

/** The `VERCEL=1` serverless cache root as the app resolves it (must be outside the checkout). */
async function serverlessCacheRoot() {
  try {
    const url = pathToFileURL(join(REPO_ROOT, "gev/src/data/cacheRoot.js")).href;
    const mod = await import(url);
    return mod.gevCacheDir({ VERCEL: "1" }, REPO_ROOT);
  } catch {
    return null;
  }
}

async function request(baseUrl, path, { method = "GET", headers, body } = {}) {
  const res = await fetch(new URL(path, baseUrl), {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(30000),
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
  return { status: res.status, contentType, text, json, headers: Object.fromEntries(res.headers.entries()) };
}

/** Compare a lowercase header map against SECURITY_HEADERS. */
function securityHeaderDiff(headers) {
  const missing = [];
  const wrong = [];
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    const actual = headers[name];
    if (actual === undefined) missing.push(name);
    else if (actual !== value) wrong.push(`${name}=${JSON.stringify(actual)} (want ${JSON.stringify(value)})`);
  }
  return { missing, wrong, ok: missing.length === 0 && wrong.length === 0 };
}

function securityHeaderDetail(diff, headers) {
  const sent = Object.entries(SECURITY_HEADERS).map(([name]) => `${name}=${headers[name] ?? "<missing>"}`);
  const problems = [...diff.missing.map((name) => `missing ${name}`), ...diff.wrong];
  return problems.length ? `${problems.join(", ")} — got ${sent.join("; ")}` : sent.join("; ");
}

function bootFunction(outputRoot) {
  const funcDir = join(outputRoot, "functions/__server.func");
  const entry = join(funcDir, "index.mjs");
  const srvxScript = join(REPO_ROOT, "node_modules/srvx/bin/srvx.mjs");
  const srvxBin = join(REPO_ROOT, "node_modules/.bin/srvx");
  if (!statOrNull(entry)) {
    return Promise.resolve({
      ok: false,
      detail: `missing ${displayPath(entry)} — cannot boot the built function`,
      child: null,
    });
  }
  if (!existsSync(srvxScript) && !existsSync(srvxBin)) {
    return Promise.resolve({
      ok: false,
      detail: "srvx not found in node_modules (run npm ci before the check)",
      child: null,
    });
  }
  const command = existsSync(srvxScript) ? process.execPath : srvxBin;
  const argv = existsSync(srvxScript) ? [srvxScript] : [];
  const env = { ...process.env, VERCEL: "1" };
  // Force the serverless keyless defaults so the contract check is deterministic
  // even on a developer machine that has a cache dir or FIRMS key exported.
  delete env.GEV_CACHE_DIR;
  delete env.FIRMS_MAP_KEY;
  const child = spawn(
    command,
    [
      ...argv,
      "--prod",
      "--port",
      "0",
      "--host",
      "127.0.0.1",
      "--static",
      join(outputRoot, "static"),
      entry,
    ],
    { cwd: funcDir, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const tail = (text) => {
      const cleaned = text.trim().split("\n").slice(-3).join(" | ");
      return cleaned ? ` — ${cleaned.slice(0, 240)}` : "";
    };
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ child, ...outcome });
    };
    const timer = setTimeout(
      () => finish({ ok: false, detail: `srvx did not print a listening URL within 20s${tail(stderr || stdout)}` }),
      20000,
    );
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      const match = /Listening on:\s*(http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
      if (match) {
        finish({
          ok: true,
          baseUrl: match[1],
          detail: `srvx --prod --port 0 listening on ${match[1]} (VERCEL=1, static served from static/)`,
        });
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => finish({ ok: false, detail: `srvx spawn failed: ${err.message}` }));
    child.on("exit", (code, signal) =>
      finish({ ok: false, detail: `srvx exited before listening (code ${code}, signal ${signal})${tail(stderr)}` }),
    );
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  for (let i = 0; i < 30; i++) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // already gone
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`[check:deploy] ${args.error}`);
    process.exit(1);
  }
  const outputRoot = resolve(process.env.VERCEL_OUTPUT_DIR || join(REPO_ROOT, ".vercel/output"));
  const results = [];
  const runCheck = async (name, fn) => {
    let outcome;
    try {
      outcome = await fn();
    } catch (err) {
      outcome = { ok: false, detail: String(err?.message || err).slice(0, 300) };
    }
    results.push({
      name,
      ok: Boolean(outcome.ok),
      detail: outcome.detail ?? "",
      ...(outcome.measured ? { measured: outcome.measured } : {}),
    });
    console.log(`[check:deploy] ${outcome.ok ? "PASS" : "FAIL"} ${name} — ${outcome.detail ?? ""}`);
    return outcome;
  };

  // --- 1. build-output config routes -------------------------------------
  const configPath = join(outputRoot, "config.json");
  let config = null;
  await runCheck("output_config_parses", () => {
    if (!statOrNull(configPath)) {
      return { ok: false, detail: `missing ${displayPath(configPath)} — run npm run build first` };
    }
    try {
      config = JSON.parse(readFileSync(configPath, "utf8"));
    } catch (err) {
      return { ok: false, detail: `config.json is not valid JSON: ${err.message}` };
    }
    const ok = Array.isArray(config?.routes) && config.routes.length > 0;
    return {
      ok,
      detail: ok ? `v${config.version ?? "?"}, ${config.routes.length} routes` : "config.json has no routes array",
      measured: { version: config?.version ?? null, routes: config?.routes?.length ?? 0 },
    };
  });

  const routes = Array.isArray(config?.routes) ? config.routes : [];
  await runCheck("output_config_filesystem_route", () => {
    const index = routes.findIndex((route) => route && route.handle === "filesystem");
    return {
      ok: index >= 0,
      detail: index >= 0 ? `routes[${index}].handle = "filesystem"` : 'no { handle: "filesystem" } route',
      measured: { routeIndex: index },
    };
  });

  await runCheck("output_config_server_dest_route", () => {
    const fsIndex = routes.findIndex((route) => route && route.handle === "filesystem");
    const index = routes.findIndex((route) => route && route.src === "/(.*)" && route.dest === "/__server");
    const ok = index >= 0 && fsIndex >= 0 && fsIndex < index;
    let detail;
    if (index < 0) detail = 'no { src: "/(.*)", dest: "/__server" } route';
    else if (fsIndex < 0) detail = `routes[${index}] → /__server, but no filesystem handle precedes it`;
    else if (fsIndex > index) detail = `routes[${index}] → /__server comes BEFORE routes[${fsIndex}] filesystem handle`;
    else detail = `routes[${index}] src "/(.*)" → dest "/__server", after routes[${fsIndex}] filesystem handle`;
    return { ok, detail, measured: { routeIndex: index, filesystemIndex: fsIndex } };
  });

  // --- 2. baseline security headers declared for the filesystem handle ---
  // Static assets are served by Vercel's filesystem route and never reach the
  // Nitro middleware, so vercel.json must carry the same header set.
  await runCheck("vercel_config_security_headers", () => {
    const vercelPath = join(REPO_ROOT, "vercel.json");
    if (!statOrNull(vercelPath)) return { ok: false, detail: "missing vercel.json" };
    let vercelConfig;
    try {
      vercelConfig = JSON.parse(readFileSync(vercelPath, "utf8"));
    } catch (err) {
      return { ok: false, detail: `vercel.json is not valid JSON: ${err.message}` };
    }
    const entries = Array.isArray(vercelConfig?.headers) ? vercelConfig.headers : [];
    const merged = {};
    for (const entry of entries) {
      if (!entry || !Array.isArray(entry.headers)) continue;
      for (const pair of entry.headers) {
        if (pair && typeof pair.key === "string" && typeof pair.value === "string") {
          merged[pair.key.toLowerCase()] = pair.value;
        }
      }
    }
    const diff = securityHeaderDiff(merged);
    const ok = entries.length > 0 && diff.ok;
    return {
      ok,
      detail: `${diff.ok ? "declared" : "MISMATCH"} — ${entries.length} rule(s); ${securityHeaderDetail(diff, merged)}`,
      measured: { rules: entries.length, headers: merged },
    };
  });

  // --- 3. Cesium static bundle (version-pinned) ---------------------------
  let cesiumVersion = "";
  let cesiumVersionError = null;
  try {
    cesiumVersion = readCesiumVersion(REPO_ROOT);
  } catch (err) {
    cesiumVersionError = String(err?.message || err);
  }
  const cesiumRootDir = join(outputRoot, "static/cesium");
  const cesiumDir = cesiumVersion ? join(cesiumRootDir, cesiumVersion) : null;
  const cesiumBase = cesiumVersion ? cesiumBaseUrl(cesiumVersion) : null;

  await runCheck("cesium_version_resolved", () => ({
    ok: Boolean(cesiumVersion),
    detail: cesiumVersion
      ? `node_modules/cesium/package.json version ${cesiumVersion} → ${cesiumBasePath(cesiumVersion)}/`
      : `cannot read node_modules/cesium/package.json: ${cesiumVersionError}`,
    measured: { version: cesiumVersion || null },
  }));

  await runCheck("cesium_main_bundle", () => {
    if (!cesiumDir) return { ok: false, detail: "Cesium version unresolved — see cesium_version_resolved" };
    const file = join(cesiumDir, "Cesium.js");
    const size = fileSize(file);
    const ok = size !== null && size >= CESIUM_JS_MIN_BYTES;
    return {
      ok,
      detail:
        size === null
          ? `missing ${displayPath(file)}`
          : `static/cesium/${cesiumVersion}/Cesium.js ${size} B (min ${CESIUM_JS_MIN_BYTES})`,
      measured: { bytes: size ?? 0 },
    };
  });

  await runCheck("cesium_unversioned_path_absent", () => {
    const bare = join(cesiumRootDir, "Cesium.js");
    const barePresent = Boolean(statOrNull(bare));
    let entries = null;
    try {
      entries = readdirSync(cesiumRootDir, { withFileTypes: true }).map((entry) => entry.name);
    } catch {
      entries = null;
    }
    const stale = (entries ?? []).filter((name) => name !== cesiumVersion);
    const ok = Boolean(cesiumVersion) && !barePresent && stale.length === 0;
    let detail;
    if (!entries) detail = "missing static/cesium";
    else if (barePresent) detail = `bare ${displayPath(bare)} still present — Cesium must be served only from ${cesiumBase}`;
    else if (stale.length) detail = `stale entries beside static/cesium/${cesiumVersion}: ${stale.slice(0, 6).join(", ")}`;
    else detail = `static/cesium contains only the pinned ${cesiumVersion} directory (no static/cesium/Cesium.js)`;
    return { ok, detail, measured: { barePresent, stale } };
  });

  await runCheck("cesium_workers_nonempty", () => {
    if (!cesiumDir) return { ok: false, detail: "Cesium version unresolved — see cesium_version_resolved" };
    const stats = dirStats(join(cesiumDir, "Workers"));
    const ok = Boolean(stats) && stats.files > 0;
    return {
      ok,
      detail: stats
        ? `static/cesium/${cesiumVersion}/Workers ${stats.files} files, ${stats.bytes} B`
        : `missing static/cesium/${cesiumVersion}/Workers`,
      measured: { files: stats?.files ?? 0 },
    };
  });

  await runCheck("cesium_static_size", () => {
    if (!cesiumDir) return { ok: false, detail: "Cesium version unresolved — see cesium_version_resolved" };
    const stats = dirStats(cesiumDir);
    const ok = Boolean(stats) && stats.bytes >= CESIUM_MIN_BYTES;
    return {
      ok,
      detail: stats
        ? `static/cesium/${cesiumVersion} ${(stats.bytes / 1048576).toFixed(1)} MiB in ${stats.files} files (min 20.0 MiB)`
        : `missing static/cesium/${cesiumVersion}`,
      measured: { bytes: stats?.bytes ?? 0, files: stats?.files ?? 0 },
    };
  });

  // The deployment serves this tree immutable: the header route must exist in
  // the built config.json (what Vercel actually applies to the filesystem
  // handle) and in vercel.json for the platform config.
  await runCheck("cesium_immutable_header_route", () => {
    if (!cesiumVersion) return { ok: false, detail: "Cesium version unresolved — see cesium_version_resolved" };
    const expectedSrc = `${cesiumBasePath(cesiumVersion)}/(.*)`;
    const headerRoutes = routes
      .map((route, index) => ({ route, index }))
      .filter(({ route }) => route && route.headers && typeof route.headers["cache-control"] === "string");
    const cesiumRoute = headerRoutes.find(({ route }) => {
      const src = String(route.src ?? "");
      return src === expectedSrc || src.startsWith(`${cesiumBasePath(cesiumVersion)}/`);
    });
    const fsIndex = routes.findIndex((route) => route && route.handle === "filesystem");
    const header = cesiumRoute?.route?.headers?.["cache-control"] ?? null;
    const immutable = Boolean(header) && /max-age=31536000/.test(header) && /immutable/.test(header);
    const ok = Boolean(cesiumRoute) && immutable && fsIndex >= 0 && cesiumRoute.index < fsIndex;

    let vercelHeadersOk = false;
    let vercelDetail = "vercel.json missing";
    try {
      const vercel = JSON.parse(readFileSync(join(REPO_ROOT, "vercel.json"), "utf8"));
      const rule = (vercel.headers ?? []).find((entry) => entry?.source === "/cesium/(.*)");
      const value = rule?.headers?.find((h) => String(h?.key ?? "").toLowerCase() === "cache-control")?.value;
      vercelHeadersOk = Boolean(value) && /max-age=31536000/.test(value) && /immutable/.test(value);
      vercelDetail = `vercel.json /cesium/(.*) cache-control ${JSON.stringify(value ?? null)}`;
    } catch (err) {
      vercelDetail = `vercel.json unreadable: ${err.message}`;
    }

    let detail;
    if (!cesiumRoute) {
      detail = `no cache-control route for ${cesiumBasePath(cesiumVersion)}/(.*) in config.json routes (have: ${headerRoutes
        .map(({ route }) => route.src)
        .join(", ") || "none"})`;
    } else if (!immutable) {
      detail = `route ${cesiumRoute.route.src} cache-control ${JSON.stringify(header)} is not max-age=31536000, immutable`;
    } else if (fsIndex < 0 || cesiumRoute.index >= fsIndex) {
      detail = `route ${cesiumRoute.route.src} at index ${cesiumRoute.index} does not precede the filesystem handle (${fsIndex})`;
    } else {
      detail = `config.json routes[${cesiumRoute.index}] ${cesiumRoute.route.src} → ${header}; ${vercelDetail}`;
    }
    return {
      ok: ok && vercelHeadersOk,
      detail,
      measured: {
        routeIndex: cesiumRoute?.index ?? -1,
        cacheControl: header,
        vercelHeadersOk,
      },
    };
  });

  // --- 3. SSR function entrypoint ----------------------------------------
  const funcDir = join(outputRoot, "functions/__server.func");
  const entryPath = join(funcDir, "index.mjs");
  await runCheck("server_function_entrypoint", () => {
    const st = statOrNull(entryPath);
    if (!st || !st.isFile()) {
      return { ok: false, detail: `missing ${displayPath(entryPath)}` };
    }
    const source = readFileSync(entryPath, "utf8");
    const hasDefault = /export\s*\{[^}]*\bdefault\b[^}]*\}|export\s+default\b/.test(source);
    const ok = st.size >= ENTRY_MIN_BYTES && hasDefault;
    return {
      ok,
      detail: `index.mjs ${st.size} B (min ${ENTRY_MIN_BYTES}), default export ${
        hasDefault ? "present" : "MISSING"
      }`,
      measured: { bytes: st.size, hasDefault },
    };
  });

  await runCheck("ais_ws_transport_bundled", () => {
    // The Open Waters AIS proxy needs a WebSocket client with terminate();
    // Node's built-in WebSocket has none. Vercel runs the function from
    // /var/task with no repo node_modules above it, so `ws` must be inside the
    // function output (bundled via noExternals in vite.config.ts). Before the
    // fix the lazily createRequire()'d package was absent and production
    // reported Open Waters as "unsupported" with zero vessels.
    const files = [];
    const stack = [funcDir];
    while (stack.length) {
      const dir = stack.pop();
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!entry.isFile() || !/\.(m?js|cjs)$/.test(entry.name)) continue;
        let text = "";
        try {
          text = readFileSync(full, "utf8");
        } catch {
          continue;
        }
        files.push({ rel: relative(funcDir, full), full, text });
      }
    }
    const wsFiles = files.filter((file) => file.text.includes("Sec-WebSocket-Key"));
    const proxyHosts = files.filter((file) => file.text.includes("aisWebSocketImpl"));
    const linked = [];
    for (const host of proxyHosts) {
      if (host.text.includes("Sec-WebSocket-Key")) {
        linked.push(`${host.rel} (inlined)`);
        continue;
      }
      for (const match of host.text.matchAll(/from\s+["']([^"']+\.mjs)["']/g)) {
        const target = resolve(dirname(host.full), match[1]);
        if (!existsSync(target)) continue;
        if (relative(funcDir, target).startsWith("node_modules")) continue;
        const targetText = readFileSync(target, "utf8");
        if (targetText.includes("Sec-WebSocket-Key")) linked.push(`${host.rel} → ${relative(funcDir, target)}`);
      }
    }
    const ok = wsFiles.length > 0 && proxyHosts.length > 0 && linked.length > 0;
    let detail;
    if (!proxyHosts.length) detail = "no function chunk carries the AIS WebSocket proxy — cannot verify its transport";
    else if (!wsFiles.length) detail = `ws is not bundled in the function (no Sec-WebSocket-Key in ${files.length} files); add noExternals for ws + a static ws import`;
    else if (!linked.length) detail = `ws bundle ${wsFiles.map((f) => f.rel).join(", ")} is not imported by the AIS proxy chunk (${proxyHosts.map((f) => f.rel).join(", ")})`;
    else detail = `ws bundled in ${wsFiles.map((f) => f.rel).join(", ")}; AIS proxy ${linked.join(", ")}`;
    return {
      ok,
      detail,
      measured: { wsFiles: wsFiles.map((f) => f.rel), proxyHosts: proxyHosts.map((f) => f.rel), linked },
    };
  });

  // --- 4. boot the built function and assert its HTTP contract -----------
  const before = writeWatch(outputRoot);
  const boot = await runCheck("server_function_boots", () => bootFunction(outputRoot));
  const baseUrl = boot.ok ? boot.baseUrl : null;
  const notBooted = { ok: false, detail: "built function did not boot — see server_function_boots" };

  try {
    await runCheck("app_document_title", async () => {
      if (!baseUrl) return notBooted;
      const r = await request(baseUrl, "/");
      const title = htmlTitle(r.text);
      const hasMount = /id="gev-mount"/.test(r.text);
      const contentType = r.contentType.split(";")[0];
      const ok = r.status === 200 && r.contentType.includes("text/html") && title === TITLE && hasMount;
      return {
        ok,
        detail: `status ${r.status} ${contentType} ${r.text.length}B, <title> ${JSON.stringify(title)}${
          hasMount ? ", #gev-mount present" : ", #gev-mount MISSING"
        }`,
        measured: { status: r.status, title, bytes: r.text.length },
      };
    });

    await runCheck("app_community_link", async () => {
      if (!baseUrl) return notBooted;
      const doc = await request(baseUrl, "/");
      const refs = [
        ...new Set(
          [...doc.text.matchAll(/(?:href|src)="(\/assets\/[^"]+\.js)"/g)].map((match) => match[1]),
        ),
      ];
      const foundIn = [];
      const bad = [];
      for (const ref of refs) {
        const asset = await request(baseUrl, ref);
        if (asset.status !== 200) {
          bad.push(`${ref} ${asset.status}`);
          continue;
        }
        if (asset.text.includes('id="community-btn"') && asset.text.includes(COMMUNITY_URL)) {
          foundIn.push(ref);
        }
      }
      const ok = refs.length > 0 && bad.length === 0 && foundIn.length > 0;
      let detail;
      if (ok) {
        detail = `#community-btn + ${COMMUNITY_URL} served from ${foundIn.join(", ")} (${refs.length} referenced chunks 200)`;
      } else if (refs.length === 0) {
        detail = "no /assets/*.js chunks referenced by the document — cannot locate the community link";
      } else if (bad.length) {
        detail = `referenced client chunks failed: ${bad.join(", ")}`;
      } else {
        detail = `no referenced chunk carries #community-btn + ${COMMUNITY_URL} (checked ${refs.join(", ")})`;
      }
      return { ok, detail, measured: { chunks: refs.length, foundIn } };
    });

    await runCheck("cesium_versioned_document_base", async () => {
      if (!baseUrl) return notBooted;
      if (!cesiumBase) return { ok: false, detail: "Cesium version unresolved — see cesium_version_resolved" };
      const doc = await request(baseUrl, "/");
      const expectedHref = `${cesiumBase}Widgets/widgets.css`;
      const hasHref = doc.text.includes(`href="${expectedHref}"`);
      const legacyHref = /href="\/cesium\/Widgets\/widgets\.css"/.test(doc.text);
      const refs = [
        ...new Set([...doc.text.matchAll(/(?:href|src)="(\/assets\/[^"]+\.js)"/g)].map((match) => match[1])),
      ];
      const carriers = [];
      const bad = [];
      for (const ref of refs) {
        const asset = await request(baseUrl, ref);
        if (asset.status !== 200) {
          bad.push(`${ref} ${asset.status}`);
          continue;
        }
        if (asset.text.includes(cesiumBase)) carriers.push(ref);
      }
      const ok = hasHref && !legacyHref && carriers.length > 0 && bad.length === 0;
      let detail;
      if (ok) {
        detail = `document links ${expectedHref} and ${carriers.join(", ")} embeds ${cesiumBase} (${refs.length} chunks 200)`;
      } else if (!hasHref) {
        detail = `document does not link ${expectedHref}${
          legacyHref ? " (still links the unversioned /cesium/Widgets/widgets.css)" : ""
        }`;
      } else if (legacyHref) {
        detail = "document still links the unversioned /cesium/Widgets/widgets.css";
      } else if (bad.length) {
        detail = `referenced client chunks failed: ${bad.join(", ")}`;
      } else {
        detail = `no referenced chunk embeds the Cesium base ${cesiumBase} (checked ${refs.join(", ") || "none"})`;
      }
      return { ok, detail, measured: { expectedHref, hasHref, legacyHref, carriers } };
    });

    await runCheck("api_geocode_missing_q_400", async () => {
      if (!baseUrl) return notBooted;
      const r = await request(baseUrl, "/api/geocode");
      const ok = r.status === 400 && r.contentType.includes("json") && typeof r.json?.error === "string";
      return {
        ok,
        detail: `status ${r.status} ${r.contentType.split(";")[0]}, body ${r.text.slice(0, 120)}`,
        measured: { status: r.status, error: r.json?.error ?? null },
      };
    });

    await runCheck("api_geocode_post_405", async () => {
      if (!baseUrl) return notBooted;
      const r = await request(baseUrl, "/api/geocode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const ok = r.status === 405 && r.contentType.includes("json") && typeof r.json?.error === "string";
      return {
        ok,
        detail: `status ${r.status} ${r.contentType.split(";")[0]}, body ${r.text.slice(0, 120)}`,
        measured: { status: r.status, error: r.json?.error ?? null },
      };
    });

    await runCheck("api_firms_keyless_200", async () => {
      if (!baseUrl) return notBooted;
      const r = await request(baseUrl, "/api/firms");
      const ok =
        r.status === 200 && r.contentType.includes("json") && r.json?.keyRequired === true && r.json?.error === "no_key";
      return {
        ok,
        detail: `status ${r.status} ${r.contentType.split(";")[0]}, keyRequired ${r.json?.keyRequired}, error ${JSON.stringify(
          r.json?.error ?? null,
        )}`,
        measured: { status: r.status, keyRequired: r.json?.keyRequired ?? null },
      };
    });

    // --- 5. baseline security headers on every app-server response --------
    const securitySpecs = [
      { name: "security_headers_document", path: "/", status: 200, type: "text/html" },
      { name: "security_headers_manifest", path: "/manifest.webmanifest", status: 200, type: "json" },
      { name: "security_headers_api_firms", path: "/api/firms", status: 200, type: "json" },
      { name: "security_headers_api_geocode_400", path: "/api/geocode", status: 400, type: "json" },
    ];
    for (const spec of securitySpecs) {
      await runCheck(spec.name, async () => {
        if (!baseUrl) return notBooted;
        const r = await request(baseUrl, spec.path);
        const diff = securityHeaderDiff(r.headers);
        const shapeOk = r.status === spec.status && r.contentType.includes(spec.type);
        const ok = shapeOk && diff.ok;
        const sent = Object.fromEntries(
          Object.keys(SECURITY_HEADERS).map((name) => [name, r.headers[name] ?? null]),
        );
        return {
          ok,
          detail: `status ${r.status} ${r.contentType.split(";")[0]}${
            shapeOk ? "" : ` (want ${spec.status} ${spec.type})`
          }; ${securityHeaderDetail(diff, r.headers)}`,
          measured: { status: r.status, headers: sent },
        };
      });
    }

    // --- 6. nothing written to the checkout or the deployment tree -------
    await runCheck("no_runtime_fs_writes", async () => {
      const after = writeWatch(outputRoot);
      const changes = diffWriteWatch(before, after);
      const cacheRoot = await serverlessCacheRoot();
      const outside =
        Boolean(cacheRoot) &&
        cacheRoot !== REPO_ROOT &&
        !cacheRoot.startsWith(REPO_ROOT + sep) &&
        !cacheRoot.startsWith(outputRoot + sep);
      const ok = changes.length === 0 && outside;
      const writes = changes.length
        ? `writes detected: ${changes.slice(0, 6).join("; ")}${changes.length > 6 ? ` (+${changes.length - 6} more)` : ""}`
        : `no writes: .gev-cache ${describeDir(before.repoCache)}, gev/.gev-logs ${describeDir(
            before.repoLogs,
          )}, output tree ${Object.keys(before.outputTree.entries).length} entries unchanged`;
      const cache = cacheRoot
        ? `VERCEL=1 cache root ${cacheRoot} (${outside ? "outside" : "INSIDE"} the checkout)`
        : "VERCEL=1 cache root unresolved (gev/src/data/cacheRoot.js import failed)";
      return {
        ok,
        detail: `${writes}; ${cache}`,
        measured: { changes: changes.length, cacheRoot: cacheRoot ?? null, cacheOutsideCheckout: outside },
      };
    });
  } finally {
    await stopChild(boot.child);
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const report = {
    outputRoot,
    checkedAt: new Date().toISOString(),
    passed,
    failed,
    total: results.length,
    results,
  };
  mkdirSync(args.out, { recursive: true });
  const reportPath = join(args.out, "report.json");
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`[check:deploy] ${passed}/${results.length} passed${failed ? `, ${failed} failed` : ""} — report ${reportPath}`);
  if (failed) {
    console.log(`[check:deploy] FAILED: ${results.filter((r) => !r.ok).map((r) => r.name).join(", ")}`);
  }
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}` || import.meta.url === `file://${resolve(process.argv[1] ?? "")}`) {
  await main();
}
