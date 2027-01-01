import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  UNKNOWN_VERSION,
  VERSION_APP_NAME,
  createVersionInfoHandler,
  normalizeBuiltAt,
  resolveVersionInfo,
  shortCommit,
  versionInfoHandler,
} from "./versionInfo.js";

const FULL_SHA = "585216a1b2c3d4e5f60718293a4b5c6d7e8f9012";

function invoke(handler, method) {
  const out = { status: null, headers: null, body: null };
  const res = {
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers;
    },
    end(body) {
      out.body = body ?? "";
    },
  };
  handler({ method, url: "/api/version" }, res);
  return out;
}

test("shortCommit trims a full sha to 7 hex characters, else unknown", () => {
  assert.equal(shortCommit(FULL_SHA), "585216a");
  assert.equal(shortCommit("585216a"), "585216a");
  assert.equal(shortCommit("  585216a1b2c3  "), "585216a");
  assert.equal(shortCommit(""), UNKNOWN_VERSION);
  assert.equal(shortCommit(null), UNKNOWN_VERSION);
  assert.equal(shortCommit(undefined), UNKNOWN_VERSION);
  assert.equal(shortCommit("not-a-sha"), UNKNOWN_VERSION);
  assert.equal(shortCommit("unknown"), UNKNOWN_VERSION);
  assert.equal(shortCommit({}), UNKNOWN_VERSION);
});

test("normalizeBuiltAt keeps a parseable ISO timestamp, else unknown", () => {
  assert.equal(normalizeBuiltAt("2027-01-01T00:00:00.000Z"), "2027-01-01T00:00:00.000Z");
  assert.equal(normalizeBuiltAt(""), UNKNOWN_VERSION);
  assert.equal(normalizeBuiltAt("not a date"), UNKNOWN_VERSION);
  assert.equal(normalizeBuiltAt(null), UNKNOWN_VERSION);
});

test("env VERCEL_GIT_COMMIT_SHA wins and is reported as a short sha", () => {
  const info = resolveVersionInfo({
    env: { VERCEL_GIT_COMMIT_SHA: FULL_SHA },
    baked: { commit: "aaaaaaa", builtAt: "2026-12-31T00:00:00.000Z" },
  });
  assert.deepEqual(info, {
    name: VERSION_APP_NAME,
    commit: "585216a",
    builtAt: "2026-12-31T00:00:00.000Z",
  });
});

test("falls back to the baked build commit when the env sha is missing", () => {
  const baked = { commit: "19fedcb", builtAt: "2027-01-01T01:23:45.000Z" };
  assert.deepEqual(resolveVersionInfo({ env: {}, baked }), {
    name: VERSION_APP_NAME,
    commit: "19fedcb",
    builtAt: "2027-01-01T01:23:45.000Z",
  });
  assert.deepEqual(resolveVersionInfo({ env: { VERCEL_GIT_COMMIT_SHA: "" }, baked }), {
    name: VERSION_APP_NAME,
    commit: "19fedcb",
    builtAt: "2027-01-01T01:23:45.000Z",
  });
});

test("missing env and missing/garbage bake → unknown, never throws", () => {
  assert.deepEqual(resolveVersionInfo({ env: {}, baked: {} }), {
    name: VERSION_APP_NAME,
    commit: UNKNOWN_VERSION,
    builtAt: UNKNOWN_VERSION,
  });
  assert.deepEqual(resolveVersionInfo({ env: {}, baked: { commit: "nope", builtAt: "nope" } }), {
    name: VERSION_APP_NAME,
    commit: UNKNOWN_VERSION,
    builtAt: UNKNOWN_VERSION,
  });
  // A throwing env getter must degrade to unknown, not propagate.
  const hostileEnv = {};
  Object.defineProperty(hostileEnv, "VERCEL_GIT_COMMIT_SHA", {
    get() {
      throw new Error("boom");
    },
  });
  assert.deepEqual(resolveVersionInfo({ env: hostileEnv, baked: { commit: 42, builtAt: null } }), {
    name: VERSION_APP_NAME,
    commit: UNKNOWN_VERSION,
    builtAt: UNKNOWN_VERSION,
  });
});

test("GET /api/version returns 200 JSON, no-store", () => {
  const handler = createVersionInfoHandler({
    env: { VERCEL_GIT_COMMIT_SHA: FULL_SHA },
    baked: { commit: "aaaaaaa", builtAt: "2027-01-01T00:00:00.000Z" },
  });
  const res = invoke(handler, "GET");
  assert.equal(res.status, 200);
  assert.match(res.headers["Content-Type"], /application\/json/);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(JSON.parse(res.body), {
    name: VERSION_APP_NAME,
    commit: "585216a",
    builtAt: "2027-01-01T00:00:00.000Z",
  });
});

test("non-GET /api/version is rejected with 405", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const res = invoke(versionInfoHandler, method);
    assert.equal(res.status, 405, `${method} must be 405`);
    assert.match(res.headers["Content-Type"], /application\/json/);
    assert.deepEqual(JSON.parse(res.body), { error: "Method Not Allowed" });
  }
});

test("default handler never throws even with an unknown build and odd request", () => {
  const res = invoke(versionInfoHandler, undefined);
  assert.equal(res.status, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.name, VERSION_APP_NAME);
  assert.equal(typeof payload.commit, "string");
  assert.equal(typeof payload.builtAt, "string");
});

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8");

test("GET /api/version is mounted once in gev/vite.config.js and the build bakes the commit", () => {
  const config = read("gev/vite.config.js");
  assert.match(config, /import \{ versionInfoHandler \} from '\.\/src\/data\/versionInfo\.js';/);
  const mounts = config.match(/middlewares\.use\('\/api\/version', versionInfoHandler\)/g) ?? [];
  assert.equal(mounts.length, 1, "exactly one /api/version mount in gev/vite.config.js");

  const rootConfig = read("vite.config.ts");
  assert.match(rootConfig, /__GEV_COMMIT__: JSON\.stringify\(GEV_COMMIT\)/);
  assert.match(rootConfig, /__GEV_BUILT_AT__: JSON\.stringify\(GEV_BUILT_AT\)/);
  assert.match(rootConfig, /git", \["rev-parse", "--short", "HEAD"\]/);
});

test("the served document carries <meta name=\"gev-commit\"> from the same module", () => {
  const root = read("src/routes/__root.tsx");
  assert.match(root, /import \{ resolveVersionInfo \} from "\.\.\/\.\.\/gev\/src\/data\/versionInfo\.js";/);
  assert.match(root, /\{ name: "gev-commit", content: resolveVersionInfo\(\)\.commit \}/);
});

test("api-smoke reports api_version and only enforces commit match on --expect-commit or GITHUB_SHA", () => {
  const smoke = read("scripts/api-smoke.mjs");
  assert.match(smoke, /name: "api_version"/);
  assert.match(smoke, /--expect-commit/);
  assert.match(smoke, /process\.env\.GITHUB_SHA/);
  assert.match(smoke, /expected === null \? true : expected !== "unknown" && measuredShort === expected/);
});
