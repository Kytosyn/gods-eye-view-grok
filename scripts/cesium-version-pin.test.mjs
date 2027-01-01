import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readCesiumVersion } from "./cesium-version.mjs";
import { cesiumBasePath, cesiumBaseUrl } from "../gev/src/cesiumBase.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8");

test("cesium asset base is version-pinned by the package version", () => {
  const version = readCesiumVersion(REPO_ROOT);
  assert.match(version, /^\d+\.\d+\.\d+/);
  assert.equal(cesiumBasePath(version), `/cesium/${version}`);
  assert.equal(cesiumBaseUrl(version), `/cesium/${version}/`);
  // No version available (e.g. a plain node --test import) → unversioned base,
  // never a mixed `/cesium/<old>/` literal.
  assert.equal(cesiumBasePath(""), "/cesium");
  assert.equal(cesiumBaseUrl(""), "/cesium/");
});

test("Cesium version comes from node_modules, never a hand-copied literal", () => {
  const config = read("vite.config.ts");
  assert.match(config, /readCesiumVersion\(workspaceRoot\)/);
  assert.doesNotMatch(config, /cesium\/\d+\.\d+\.\d+/, "vite.config.ts must not hard-code a Cesium version");
  assert.doesNotMatch(config, /['"]\/cesium\/['"]/, "vite.config.ts must not use the bare /cesium/ base");
});

test("build copies Cesium into the versioned directory and prunes stale trees", () => {
  const config = read("vite.config.ts");
  assert.match(config, /const dest = join\(cesiumRoot, CESIUM_VERSION\)/);
  assert.match(config, /entry !== CESIUM_VERSION/);
  assert.match(config, /rmSync\(/);
  assert.match(config, /__GEV_CESIUM_VERSION__/);
  assert.match(config, /__GEV_CESIUM_BASE_URL__/);
  assert.match(config, /JSON\.stringify\(CESIUM_BASE_URL\)/);
});

test("the versioned Cesium tree gets an immutable cache header route", () => {
  const config = read("vite.config.ts");
  const nitroBlock = config.slice(config.indexOf("nitro({"), config.indexOf("viteReact()"));
  assert.match(nitroBlock, /routeRules/);
  assert.ok(
    nitroBlock.includes("[`${CESIUM_BASE_PATH}/**`]"),
    "routeRules must key on the versioned Cesium base path",
  );
  assert.match(nitroBlock, /"cache-control": "public, max-age=31536000, immutable"/);
});

test("vercel.json serves /cesium/(.*) as immutable", () => {
  const vercel = JSON.parse(read("vercel.json"));
  const rule = (vercel.headers ?? []).find((entry) => entry.source === "/cesium/(.*)");
  assert.ok(rule, "vercel.json must carry a /cesium/(.*) headers rule");
  const header = rule.headers.find((h) => String(h.key).toLowerCase() === "cache-control");
  assert.ok(header, "rule must set Cache-Control");
  assert.match(header.value, /public/);
  assert.match(header.value, /max-age=31536000/);
  assert.match(header.value, /immutable/);
});

test("document head and boot code use the injected versioned base URL", () => {
  const root = read("src/routes/__root.tsx");
  assert.match(root, /\$\{CESIUM_BASE_URL\}Widgets\/widgets\.css/);
  assert.doesNotMatch(root, /"\/cesium\/Widgets\/widgets\.css"/, "head must not link the unversioned widgets.css");

  const bootCache = read("gev/src/bootCache.js");
  assert.match(bootCache, /window\.CESIUM_BASE_URL = CESIUM_BASE_URL/);
  assert.doesNotMatch(bootCache, /['"]\/cesium\/['"]/);

  const main = read("gev/src/main.js");
  assert.match(main, /window\.CESIUM_BASE_URL = CESIUM_BASE_URL/);
  assert.doesNotMatch(main, /['"]\/cesium\/['"]/);

  const debugBar = read("gev/src/bootDebugBar.js");
  assert.match(debugBar, /probeCesiumAssets\(baseUrl = CESIUM_BASE_URL\)/);
  assert.doesNotMatch(debugBar, /\/cesium\/Workers/, "stall hint must not point at the unversioned Workers path");
});

test("api-smoke requires versioned Cesium URLs and a cache-control of at least 7 days", () => {
  const smoke = read("scripts/api-smoke.mjs");
  assert.match(smoke, /const CESIUM_MIN_MAX_AGE_S = 604800;/);
  assert.ok(
    smoke.includes('const versioned = /\\/cesium\\/([^/"\'\\s]+)\\/Widgets\\/widgets\\.css/'),
    "api-smoke must read the versioned Cesium base from the served document",
  );
  assert.ok(smoke.includes("/max-age=(\\d+)/i"), "api-smoke must parse max-age from cache-control");
  assert.match(smoke, /cache-control/);
  assert.ok(!smoke.includes('request(baseUrl, "/cesium/Cesium.js"'), "must not request the unversioned path");
});

test("check-deploy-artifact asserts the pinned directory, no bare path, and the document base", () => {
  const check = read("scripts/check-deploy-artifact.mjs");
  assert.match(check, /readCesiumVersion\(REPO_ROOT\)/);
  assert.match(check, /"cesium_unversioned_path_absent"/);
  assert.match(check, /"cesium_immutable_header_route"/);
  assert.match(check, /"cesium_versioned_document_base"/);
  assert.match(check, /static\/cesium\/\$\{cesiumVersion\}\/Cesium\.js/);
  assert.ok(
    check.includes('href="\\/cesium\\/Widgets\\/widgets\\.css"'),
    "must assert the unversioned document link is gone",
  );
});
