/**
 * Deploy identity for God's Eye View: the commit and build time the running
 * server / served document was built from.
 *
 * Pure module — no fetch, no filesystem, never throws. `GET /api/version` is
 * mounted from `gev/vite.config.js` (dev server and the Nitro `/api` bridge in
 * production), and the served document carries the same short commit as
 * `<meta name="gev-commit">` (`src/routes/__root.tsx`).
 *
 * Commit precedence:
 *   1. `process.env.VERCEL_GIT_COMMIT_SHA` — Vercel exposes the deployment's
 *      commit to functions at runtime,
 *   2. `__GEV_COMMIT__` — baked by `vite.config.ts` at build time from the
 *      same env var or `git rev-parse --short HEAD`,
 *   3. the literal `"unknown"`.
 */

export const VERSION_APP_NAME = "gods-eye-view";
export const UNKNOWN_VERSION = "unknown";
const SHORT_SHA_LENGTH = 7;

/**
 * Baked by `vite.config.ts` `define`. Absent under plain `node --test` (the
 * `typeof` guard keeps that a safe read rather than a ReferenceError).
 */
const BAKED_COMMIT = typeof __GEV_COMMIT__ !== "undefined" ? String(__GEV_COMMIT__) : "";
const BAKED_BUILT_AT = typeof __GEV_BUILT_AT__ !== "undefined" ? String(__GEV_BUILT_AT__) : "";

/**
 * First 7 hex characters of a commit sha, or `"unknown"` for anything that is
 * not a sha (empty string, `"unknown"`, null, an object, …).
 * @param {unknown} sha
 * @returns {string}
 */
export function shortCommit(sha) {
  try {
    const value = String(sha ?? "").trim();
    if (!value) return UNKNOWN_VERSION;
    if (!/^[0-9a-f]{4,64}$/i.test(value)) return UNKNOWN_VERSION;
    return value.slice(0, SHORT_SHA_LENGTH).toLowerCase();
  } catch {
    return UNKNOWN_VERSION;
  }
}

/**
 * A parseable ISO-8601 timestamp string, or `"unknown"`.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeBuiltAt(value) {
  try {
    const text = String(value ?? "").trim();
    if (!text) return UNKNOWN_VERSION;
    return Number.isNaN(Date.parse(text)) ? UNKNOWN_VERSION : text;
  } catch {
    return UNKNOWN_VERSION;
  }
}

/**
 * @typedef {{ name: string, commit: string, builtAt: string }} VersionInfo
 * @typedef {{ env?: Record<string, string | undefined>, baked?: { commit?: unknown, builtAt?: unknown } }} VersionInfoOptions
 */

/**
 * Resolve the deploy identity. Never throws: any failure degrades to
 * `"unknown"` fields.
 * @param {VersionInfoOptions} [options]
 * @returns {VersionInfo}
 */
export function resolveVersionInfo({ env, baked } = {}) {
  try {
    const processEnv =
      env !== undefined ? env : typeof process !== "undefined" ? process.env : undefined;
    const bakedInfo = baked !== undefined ? baked : { commit: BAKED_COMMIT, builtAt: BAKED_BUILT_AT };
    const fromEnv = shortCommit(processEnv?.VERCEL_GIT_COMMIT_SHA);
    const commit = fromEnv !== UNKNOWN_VERSION ? fromEnv : shortCommit(bakedInfo?.commit);
    return {
      name: VERSION_APP_NAME,
      commit,
      builtAt: normalizeBuiltAt(bakedInfo?.builtAt),
    };
  } catch {
    return { name: VERSION_APP_NAME, commit: UNKNOWN_VERSION, builtAt: UNKNOWN_VERSION };
  }
}

/**
 * Connect-style handler for `GET /api/version`: 200 JSON with
 * `Cache-Control: no-store`; every other method → 405 JSON.
 * @param {VersionInfoOptions} [options]
 * @returns {(req: { method?: string } | undefined, res: { writeHead: (status: number, headers: Record<string, string>) => void, end: (body?: string) => void }) => void}
 */
export function createVersionInfoHandler(options = {}) {
  return function versionInfoHandler(req, res) {
    const method = String(req?.method ?? "GET").toUpperCase();
    if (method !== "GET") {
      res.writeHead(405, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        Allow: "GET",
      });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }
    let payload;
    try {
      payload = resolveVersionInfo(options);
    } catch {
      payload = { name: VERSION_APP_NAME, commit: UNKNOWN_VERSION, builtAt: UNKNOWN_VERSION };
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(payload));
  };
}

export const versionInfoHandler = createVersionInfoHandler();
