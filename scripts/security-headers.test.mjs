/**
 * Static guards for the baseline security response headers (CoS review cycle 4,
 * card t_2f72b3c2). The live assertion — headers on the built function — lives
 * in scripts/check-deploy-artifact.mjs (`npm run check:deploy`); these checks
 * run in `npm test` without a build so drift between the Nitro middleware and
 * vercel.json fails fast.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIDDLEWARE_DIR = join(ROOT, "server/middleware");
const MIDDLEWARE_FILE = "00-security-headers.ts";

const EXPECTED = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "camera=(), microphone=(), geolocation=(self)",
};

function middlewareHeaders() {
  const source = readFileSync(join(MIDDLEWARE_DIR, MIDDLEWARE_FILE), "utf8");
  const block = /SECURITY_HEADERS[^=]*=\s*\{([\s\S]*?)\};/.exec(source);
  assert.ok(block, "SECURITY_HEADERS literal present in the middleware");
  const map = {};
  for (const match of block[1].matchAll(/"([a-z-]+)"\s*:\s*"([^"]+)"/g)) map[match[1]] = match[2];
  return map;
}

function vercelHeaders() {
  const config = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
  // `vercel.json` carries two rules since the Cesium version-pin landed: the
  // catch-all `/(.*)` with the security header set and `/cesium/(.*)` with
  // `Cache-Control: public, max-age=31536000, immutable`. Only the catch-all
  // rule belongs to this assertion.
  const catchAll = (config.headers ?? []).find((entry) => entry.source === "/(.*)");
  assert.ok(catchAll, "vercel.json declares a catch-all /(.*) header rule");
  const map = {};
  for (const pair of catchAll.headers ?? []) map[String(pair.key).toLowerCase()] = pair.value;
  return map;
}

test("security headers: Nitro middleware emits the baseline header set", () => {
  assert.deepEqual(middlewareHeaders(), EXPECTED);
});

test("security headers: vercel.json declares the same set for static responses", () => {
  assert.deepEqual(vercelHeaders(), EXPECTED);
});

test("security headers: middleware sorts first so it wraps every response", () => {
  const files = readdirSync(MIDDLEWARE_DIR).filter((name) => /\.(ts|mts|js|mjs)$/.test(name));
  const sorted = [...files].sort((a, b) => a.localeCompare(b));
  assert.equal(
    sorted[0],
    MIDDLEWARE_FILE,
    `Nitro runs middleware in filename order; ${MIDDLEWARE_FILE} must come before ${sorted.slice(1).join(", ")} or short-circuited responses lose the headers`,
  );
  assert.ok(files.includes("pwa-chrome.ts") && files.includes("gev-api.ts"));
});
