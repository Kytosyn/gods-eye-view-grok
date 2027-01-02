/**
 * Docs integrity gate: README.md and docs/*.md must stay in step with the
 * code. Guards four regressions that reviewers caught by hand before:
 *
 *   1. a `DATA_CREDITS` key in `gev/src/data/dataCredits.js` that is not
 *      listed in `docs/DATA_SOURCES.md` (licence/attribution drift);
 *   2. a relative link or `#anchor` in README/docs that does not resolve;
 *   3. README advertising a retired env var (`AISSTREAM_API_KEY`) instead of
 *      the live AIS sources (`OPENWATERS_API_TOKEN`, `PELYR_API_KEY`,
 *      `PELYR_ENABLED`);
 *   4. the public README naming the removed platform scaffold — README is
 *      exempt from `scripts/brand-check.mjs`'s tree scan, so it is checked
 *      here.
 *
 * No network: only files inside the repo are resolved.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FORBIDDEN_PLATFORM_MENTION } from "./brand-check.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** GitHub-style heading slugs (same rule as the docs themselves use). */
function slugs(text) {
  const out = new Set();
  for (const line of text.split("\n")) {
    const m = /^#{1,6}\s+(.*)$/.exec(line);
    if (!m) continue;
    const slug = m[1]
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s+/g, "-");
    out.add(slug);
  }
  return out;
}

/** Markdown links outside fenced code blocks: [{ raw, file, frag }]. */
function relativeLinks(text) {
  const body = text.replace(/^```[\s\S]*?^```\s*$/gm, "");
  const links = [];
  for (const m of body.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const raw = m[1];
    if (/^(https?:|mailto:|tel:|\/)/.test(raw)) continue;
    const [file, frag = ""] = raw.split("#");
    links.push({ raw, file, frag });
  }
  return links;
}

const DOC_FILES = ["README.md", ...readdirSync(join(ROOT, "docs")).filter((f) => f.endsWith(".md")).sort().map((f) => `docs/${f}`)];

test("docs/ lists the README and the three core documents", () => {
  for (const rel of ["README.md", "docs/DATA_SOURCES.md", "docs/ARCHITECTURE.md", "docs/ROADMAP.md"]) {
    assert.ok(existsSync(join(ROOT, rel)), `${rel} exists`);
    assert.ok(DOC_FILES.includes(rel), `${rel} is covered by the link audit`);
  }
});

test("every DATA_CREDITS key is documented in docs/DATA_SOURCES.md", () => {
  const credits = read("gev/src/data/dataCredits.js");
  const block = credits.slice(
    credits.indexOf("export const DATA_CREDITS"),
    credits.indexOf("export const TOMTOM_CREDIT"),
  );
  const keys = [...block.matchAll(/key:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 20, `expected the full DATA_CREDITS list, got ${keys.length}`);
  const sources = read("docs/DATA_SOURCES.md");
  const undocumented = keys.filter((k) => !sources.includes("`" + k + "`"));
  assert.deepEqual(undocumented, [], `undocumented DATA_CREDITS keys: ${undocumented.join(", ")}`);
});

test("relative links and #anchors in README/docs resolve inside the repo", () => {
  const slugCache = new Map();
  const broken = [];
  for (const doc of DOC_FILES) {
    const text = read(doc);
    const dir = posix.dirname(doc);
    for (const { raw, file, frag } of relativeLinks(text)) {
      const target = file ? posix.normalize(posix.join(dir, file)) : doc;
      if (file && !existsSync(join(ROOT, target))) {
        broken.push(`${doc}: ${raw} -> ${target} (missing file)`);
        continue;
      }
      if (frag) {
        if (!slugCache.has(target)) slugCache.set(target, slugs(read(target)));
        if (!slugCache.get(target).has(frag)) {
          broken.push(`${doc}: ${raw} (missing anchor)`);
        }
      }
    }
  }
  assert.deepEqual(broken, []);
});

test("README names every mandate surface", () => {
  const readme = read("README.md");
  for (const needle of ["OpenSky", "adsb.lol", "Open Waters AIS", "Digitraffic", "CelesTrak", "/api/geocode", "/api/wiki", "https://gods-eye-view-grok.vercel.app"]) {
    assert.ok(readme.includes(needle), `README mentions ${needle}`);
  }
});

test("README documents the live AIS env vars and not the retired AISStream key", () => {
  const readme = read("README.md");
  const tokenEnv = /OPEN_WATERS_TOKEN_ENV\s*=\s*'([^']+)'/.exec(read("gev/src/data/openWatersAis.js"))?.[1];
  assert.ok(tokenEnv, "openWatersAis.js declares OPEN_WATERS_TOKEN_ENV");
  const pelyr = read("gev/src/data/pelyrAis.js");
  const pelyrKey = /PELYR_TOKEN_ENV\s*=\s*'([^']+)'/.exec(pelyr)?.[1];
  const pelyrFlag = /PELYR_ENABLED_ENV\s*=\s*'([^']+)'/.exec(pelyr)?.[1];
  assert.ok(pelyrKey && pelyrFlag, "pelyrAis.js declares its env var names");
  for (const env of [tokenEnv, pelyrKey, pelyrFlag]) {
    const named = readme.includes("`" + env + "`") || readme.includes("`" + env + "=");
    assert.ok(named, `README documents ${env}`);
  }
  assert.equal(readme.includes("AISSTREAM_API_KEY"), false, "README must not advertise the retired AISSTREAM_API_KEY");
});

test("README does not name the removed platform scaffold", () => {
  const readme = read("README.md");
  const match = FORBIDDEN_PLATFORM_MENTION.exec(readme);
  assert.equal(match, null, `README mentions a removed platform token: ${match?.[0]}`);
  assert.equal(readme.includes(["/__", "grok"].join("")), false, "README must not reference the removed install path");
});
