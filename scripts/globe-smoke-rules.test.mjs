import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { APP_NAME, GROK_MANIFEST_PATH, MANIFEST_PATH, grokRequests, isGrokRequestUrl, manifestIdentity } from "./globe-smoke-rules.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("grok request rule matches grok.com hosts and /__grok/ paths only", () => {
  assert.equal(isGrokRequestUrl("https://grok.com/grok-app-builder/extensions.js"), true);
  assert.equal(isGrokRequestUrl("https://api.grok.com/v1/ping"), true);
  assert.equal(isGrokRequestUrl("http://127.0.0.1:8081/__grok/manifest.webmanifest"), true);
  assert.equal(isGrokRequestUrl("https://x.ai/__grok/icon.png"), true);
  assert.equal(isGrokRequestUrl("http://127.0.0.1:8081/assets/routes-abc.js"), false);
  assert.equal(isGrokRequestUrl("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery"), false);
  assert.equal(isGrokRequestUrl("https://grok.example.com/__grok/"), true);
  assert.equal(isGrokRequestUrl(""), false);
  assert.equal(isGrokRequestUrl(null), false);
});

test("grokRequests keeps labels and drops clean requests", () => {
  const requests = [
    { label: "desktop", url: "http://127.0.0.1:8081/" },
    { label: "desktop", url: "https://grok.com/grok-app-builder/extensions.js" },
    { label: "mobile", url: "http://127.0.0.1:8081/__grok/manifest.webmanifest" },
    { label: "mobile", url: "http://127.0.0.1:8081/manifest.webmanifest" },
  ];
  assert.deepEqual(grokRequests(requests), [
    { label: "desktop", url: "https://grok.com/grok-app-builder/extensions.js" },
    { label: "mobile", url: "http://127.0.0.1:8081/__grok/manifest.webmanifest" },
  ]);
  assert.deepEqual(grokRequests([]), []);
  assert.deepEqual(grokRequests(undefined), []);
});

test("manifest identity requires name and short_name to be the product name", () => {
  assert.equal(APP_NAME, "God's Eye View");
  assert.deepEqual(manifestIdentity({ name: APP_NAME, short_name: APP_NAME }), {
    ok: true,
    name: APP_NAME,
    short_name: APP_NAME,
  });
  assert.equal(manifestIdentity({ name: "Grok App Builder", short_name: "Grok" }).ok, false);
  assert.equal(manifestIdentity({ name: APP_NAME }).ok, false);
  assert.equal(manifestIdentity(null).ok, false);
  assert.deepEqual(manifestIdentity(undefined), { ok: false, name: null, short_name: null });
});

test("globe-smoke carries no platform-chrome exemption and wires the new checks", () => {
  const src = readFileSync(join(ROOT, "scripts/globe-smoke.mjs"), "utf8");
  // No exemption / reclassification path survives.
  assert.doesNotMatch(src, /PLATFORM_CHROME_RE/);
  assert.doesNotMatch(src, /platformChrome/);
  assert.doesNotMatch(src, /platform-chrome warnings|platformChromeWarnings/);
  // Network request capture + the three new checks are present.
  assert.match(src, /page\.on\("request"/);
  assert.match(src, /addCheck\("network\.noGrokRequests"/);
  assert.match(src, /addCheck\("pwa\.manifest\.identity"/);
  assert.match(src, /addCheck\("pwa\.manifest\.noGrokPath"/);
  // Existing checks stay wired.
  for (const name of [
    "globe.render.desktop",
    "satellite_basemap.desktop",
    "layout.noHorizontalOverflow.desktop",
    "actionRow.desktop",
    "search.keyless",
    "layer.aircraft",
    "layer.satellites",
    "layer.vessels.api",
    "layer.vessels.ui",
    "layer.firms.state",
    "globe.render.mobile",
    "layout.noHorizontalOverflow.mobile",
    "console.noPageErrors",
    "console.noAppErrors",
    "network.noFailedApiRequests",
    "network.noGrokRequests",
    "pwa.manifest.identity",
    "pwa.manifest.noGrokPath",
  ]) {
    assert.ok(src.includes(`"${name}"`), `missing check ${name}`);
  }
  assert.match(src, /MANIFEST_PATH/);
  assert.equal(MANIFEST_PATH, "/manifest.webmanifest");
  assert.equal(GROK_MANIFEST_PATH, "/__grok/manifest.webmanifest");
});
