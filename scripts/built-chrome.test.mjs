/**
 * Built-artifact checks for the product chrome (CoS review cycle 1).
 *
 * Runs against the real Nitro serverless function output (`.vercel/output`) —
 * the code path Vercel executes — when a build is present: `npm run build`
 * first, then `npm test`. Skips with a clear reason when `.vercel/output` is
 * absent (CI builds before running unit tests, see .github/workflows/ci.yml).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, ".vercel/output");
const ENTRY = join(OUTPUT, "functions/__server.func/index.mjs");
const STATIC = join(OUTPUT, "static");
const HAS_BUILD = existsSync(ENTRY);

const SANDBOX_CHROME_RE = /grok\.com|\/__grok\/|grok-project-id|grok-app-builder/i;

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(base, attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${base}/manifest.webmanifest`);
      if (res.ok) return true;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  return false;
}

test("static output carries no sandbox chrome directory", { skip: !HAS_BUILD && "no build in .vercel/output" }, () => {
  assert.equal(existsSync(join(STATIC, "__grok")), false);
  const names = readdirSync(STATIC);
  assert.ok(names.includes("icon-180.png"), "product icon is shipped to static output");
  assert.ok(names.includes("icon-512.png"), "product icon is shipped to static output");
  assert.ok(names.includes("robots.txt"), "robots.txt is shipped to static output");
  // The manifest is dynamic (middleware), never a stale static file.
  assert.equal(names.includes("manifest.webmanifest"), false);
});

test(
  "built function serves the product manifest and a chrome-free SSR head",
  { skip: !HAS_BUILD && "no build in .vercel/output", timeout: 120_000 },
  async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(
      process.execPath,
      [
        join(ROOT, "node_modules/srvx/bin/srvx.mjs"),
        "--port",
        String(port),
        "--static",
        STATIC,
        ENTRY,
      ],
      { cwd: ROOT, env: { ...process.env, VERCEL: "1" }, stdio: "ignore" },
    );
    try {
      assert.ok(await waitForServer(base), "built function did not start listening");

      const rootRes = await fetch(`${base}/`);
      assert.equal(rootRes.status, 200);
      const html = await rootRes.text();
      assert.doesNotMatch(html, SANDBOX_CHROME_RE, "SSR head leaked sandbox chrome");
      assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"\/>/);
      assert.match(html, /<link rel="apple-touch-icon" href="\/icon-180\.png"\/>/);
      assert.match(html, /property="og:title" content="God&#39;s Eye View"/);
      assert.match(html, /name="twitter:card" content="summary_large_image"/);
      // Canonical Open Graph identity (CoS review cycle 6): valid og:type and
      // absolute share URLs on the production origin even though the request
      // Host is 127.0.0.1 (the baked site.url supplies the origin).
      assert.match(html, /property="og:type" content="website"/);
      assert.doesNotMatch(html, /property="og:type" content="x:game"/);
      assert.match(html, /property="og:url" content="https:\/\/gods-eye-view-grok\.vercel\.app\/"/);
      assert.match(html, /property="og:site_name" content="God&#39;s Eye View"/);
      assert.match(html, /property="og:image" content="https:\/\/gods-eye-view-grok\.vercel\.app\/og\.jpg"/);
      assert.match(html, /name="twitter:image" content="https:\/\/gods-eye-view-grok\.vercel\.app\/og\.jpg"/);
      assert.match(html, /property="og:description" content="[^"]+"/);
      // Head chrome is injected once, not duplicated by the middleware.
      assert.equal(html.split('rel="manifest"').length - 1, 1);
      assert.equal(html.split('property="og:title"').length - 1, 1);

      const robotsRes = await fetch(`${base}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      assert.match(String(robotsRes.headers.get("content-type")), /text\/plain/);
      assert.match(await robotsRes.text(), /User-agent: \*/);

      const manifestRes = await fetch(`${base}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      assert.match(String(manifestRes.headers.get("content-type")), /application\/manifest\+json/);
      const raw = await manifestRes.text();
      assert.doesNotMatch(raw, SANDBOX_CHROME_RE);
      const manifest = JSON.parse(raw);
      assert.equal(manifest.name, "God's Eye View");
      assert.equal(manifest.short_name, "God's Eye View");
      assert.equal(manifest.start_url, "/");
      assert.equal(manifest.scope, "/");
      assert.equal(manifest.display, "standalone");
      assert.deepEqual(
        manifest.icons.map((icon) => icon.src),
        ["/icon-180.png", "/icon-512.png"],
      );

      const sandboxRes = await fetch(`${base}/__grok/manifest.webmanifest`);
      assert.equal(sandboxRes.status, 404);

      const iconRes = await fetch(`${base}/icon-180.png`);
      assert.equal(iconRes.status, 200);
      assert.match(String(iconRes.headers.get("content-type")), /image\/png/);
    } finally {
      child.kill("SIGTERM");
    }
  },
);
