/**
 * Bundled deployment-path check for the Open Waters AIS WebSocket transport.
 *
 * Production reported Open Waters as "unsupported" with zero vessels after
 * PR #26 because the lazily createRequire()'d `ws` package was not in the
 * Vercel function output. This test runs against the real `.vercel/output`
 * build: it copies the function directory to an isolated temp dir (no repo
 * node_modules above it — the layout Vercel's /var/task uses), boots it with
 * VERCEL=1 and points OPENWATERS_URL at a local WebSocket stand-in, then
 * asserts `/api/ais-live` answers live Open Waters vessels over the bundled ws
 * transport.
 *
 * Skips with a clear reason when `.vercel/output` is absent (CI builds before
 * running unit tests, see .github/workflows/ci.yml).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, ".vercel/output");
const FUNC = join(OUTPUT, "functions/__server.func");
const ENTRY = join(FUNC, "index.mjs");
const STATIC = join(OUTPUT, "static");
const HAS_BUILD = existsSync(ENTRY);

function scanFunctionFiles(root) {
  const files = [];
  const stack = [root];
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
      files.push({ rel: relative(root, full), full, text });
    }
  }
  return files;
}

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

async function waitForServer(base, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`${base}/manifest.webmanifest`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return true;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  return false;
}

test(
  "built function bundles the ws transport inside the function output",
  { skip: !HAS_BUILD && "no build in .vercel/output" },
  () => {
    const files = scanFunctionFiles(FUNC);
    const wsFiles = files.filter((file) => file.text.includes("Sec-WebSocket-Key"));
    const proxyHosts = files.filter((file) => file.text.includes("aisWebSocketImpl"));
    assert.ok(proxyHosts.length > 0, "no function chunk carries the AIS WebSocket proxy");
    assert.ok(wsFiles.length > 0, "ws is not bundled inside the Vercel function output");
    const linked = proxyHosts.some((host) => {
      if (host.text.includes("Sec-WebSocket-Key")) return true;
      return [...host.text.matchAll(/from\s+["']([^"']+\.mjs)["']/g)].some((match) => {
        const target = join(dirname(host.full), match[1]);
        if (!existsSync(target)) return false;
        if (relative(FUNC, target).startsWith("node_modules")) return false;
        return readFileSync(target, "utf8").includes("Sec-WebSocket-Key");
      });
    });
    assert.ok(linked, "the AIS proxy chunk does not import the bundled ws module");
  },
);

test(
  "isolated built function serves live Open Waters vessels over the bundled ws transport",
  { skip: !HAS_BUILD && "no build in .vercel/output", timeout: 180_000 },
  async () => {
    // 1. Local Open Waters stand-in: one subscription → two PositionReports.
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((resolve, reject) => {
      wss.once("listening", resolve);
      wss.once("error", reject);
    });
    const wsPort = wss.address().port;
    const subscriptions = [];
    const upgradeHeaders = [];
    wss.on("connection", (socket, req) => {
      upgradeHeaders.push(req.headers || {});
      socket.on("error", () => {});
      socket.on("message", (data) => {
        let frame = null;
        try {
          frame = JSON.parse(String(data));
        } catch {
          return;
        }
        subscriptions.push(frame);
        const box = frame?.BoundingBoxes?.[0];
        const lat = box ? (box[0][0] + box[1][0]) / 2 : 1.29;
        const lon = box ? (box[0][1] + box[1][1]) / 2 : 103.85;
        for (const mmsi of [525024097, 525024098]) {
          socket.send(JSON.stringify({
            MessageType: "PositionReport",
            MetaData: {
              MMSI: mmsi,
              ShipName: `MOCK ${mmsi}`,
              latitude: lat + 0.01,
              longitude: lon,
              time_utc: new Date().toISOString(),
            },
            Message: { PositionReport: { Sog: 10.5, Cog: 95, TrueHeading: 95 } },
          }));
        }
      });
    });

    // 2. Isolated copy of the function dir — nothing above it provides ws.
    const isoRoot = mkdtempSync(join(tmpdir(), "gev-ais-func-"));
    const isoFunc = join(isoRoot, "__server.func");
    cpSync(FUNC, isoFunc, { recursive: true });
    assert.equal(existsSync(join(isoFunc, "index.mjs")), true);

    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      VERCEL: "1",
      OPENWATERS_API_TOKEN: "unit-test-openwaters-token",
      OPENWATERS_URL: `ws://127.0.0.1:${wsPort}`,
      OPENWATERS_INITIAL_SETTLE_MS: "200",
      OPENWATERS_INITIAL_WAIT_MS: "5000",
    };
    delete env.GEV_CACHE_DIR;
    delete env.FIRMS_MAP_KEY;
    delete env.OPENWATERS_BOUNDING_BOXES;
    delete env.AISSTREAM_BOUNDING_BOXES;
    delete env.PELYR_API_KEY;
    delete env.PELYR_ENABLED;

    let stdout = "";
    let stderr = "";
    const child = spawn(
      process.execPath,
      [
        join(ROOT, "node_modules/srvx/bin/srvx.mjs"),
        "--prod",
        "--port",
        String(port),
        "--host",
        "127.0.0.1",
        "--static",
        STATIC,
        join(isoFunc, "index.mjs"),
      ],
      { cwd: isoFunc, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });

    try {
      const up = await waitForServer(base);
      assert.ok(up, `isolated built function did not start listening — ${(stderr || stdout).slice(-400)}`);

      const res = await fetch(`${base}/api/ais-live?maxRows=50&lat=1.29&lon=103.85`, {
        signal: AbortSignal.timeout(45_000),
      });
      assert.equal(res.status, 200);
      const payload = await res.json();
      const ow = (payload.sources || []).find((entry) => entry.id === "openwaters");
      assert.ok(ow, "sources[] carries the openwaters entry");
      assert.notEqual(
        ow.status,
        "unsupported",
        `bundled function still reports the ws transport unavailable (${ow.error})`,
      );
      assert.equal(ow.status, "live", `openwaters status ${ow.status} (${ow.error})`);
      assert.ok(ow.rowCount >= 2, `openwaters rowCount ${ow.rowCount}`);
      assert.match(ow.coverage, /^Viewer 1\.29°N 103\.85°E/);
      const owRows = payload.rows.filter((row) => row.source === "openwaters");
      assert.ok(owRows.some((row) => row.mmsi === "525024097" && row.name === "MOCK 525024097"));
      assert.match(payload.sourceLabel, /Open Waters AIS/);
      assert.doesNotMatch(JSON.stringify(payload), /unit-test-openwaters-token/);

      // The stand-in saw exactly one stream, one subscription carrying the
      // token/bbox, and the identifying User-Agent.
      assert.equal(subscriptions.length, 1, "one stream per serverless collection");
      assert.equal(subscriptions[0].APIKey, "unit-test-openwaters-token");
      assert.ok(subscriptions[0].BoundingBoxes?.[0]?.[0]?.[0] <= 1.29);
      assert.match(
        String(upgradeHeaders[0]?.["user-agent"] || ""),
        /^GodsEyeView\/0\.1 \(ais-proxy;/,
      );
    } finally {
      child.kill("SIGTERM");
      await sleep(200);
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // already gone
        }
      }
      await new Promise((resolve) => wss.close(() => resolve()));
      try {
        rmSync(isoRoot, { recursive: true, force: true });
      } catch {
        // best effort — temp dir
      }
    }
  },
);
