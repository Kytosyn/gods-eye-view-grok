#!/usr/bin/env node
/**
 * Repo-runnable headless-browser smoke check for God's Eye View (Stage 2).
 *
 * Verifies, against a running server (dev :8080 or built preview :8081):
 *   1. the globe loads and renders the satellite basemap (canvas + pixel stats),
 *   2. the aircraft layer (OpenSky / adsb.lol) reports live rows,
 *   3. the satellite layer (CelesTrak TLEs) reports live rows,
 *   4. the vessel / tanker layer works keyless (Digitraffic open AIS) — both
 *      the `/api/ais-live` payload and the layer's own count in the UI,
 *   5. open search works with no API keys (`/api/geocode` backing "Tokyo"),
 *   6. desktop 1440×900 and mobile 390×844 both render with no horizontal
 *      overflow, no page errors and no app console errors.
 *
 * Unlike scripts/browser-smoke.mjs (bound to the `/workspace` sandbox), this
 * script is self-contained in the repo: paths are relative to the checkout and
 * the Chromium executable is discovered from PLAYWRIGHT / the Playwright cache.
 *
 * Usage:
 *   node scripts/globe-smoke.mjs [--url http://127.0.0.1:8080] [--out artifacts/globe-smoke]
 * Exit code 0 = all checks pass, 1 = at least one failed. Writes report.json
 * and screenshots into --out.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { checkedOutputPath, checkedUrl } from "./browser-guard.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The product build injects no third-party script, so every failed request and
// console error below is app code; report.json still carries the (always empty)
// platformChrome fields for comparability with earlier smoke runs.

function parseArgs(argv) {
  const args = {
    url: "http://127.0.0.1:8080",
    out: join(REPO_ROOT, "artifacts/globe-smoke"),
    error: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === "--url" || key === "--out") {
      const value = argv[i + 1];
      if (!value) {
        args.error = `${key} needs a value`;
        return args;
      }
      args[key.slice(2)] = value;
      i++;
    } else {
      args.error = `unknown argument: ${key}`;
      return args;
    }
  }
  return args;
}

function findChromiumExecutable() {
  for (const env of ["GEV_CHROMIUM_EXECUTABLE", "PLAYWRIGHT_CHROMIUM_EXECUTABLE", "CHROME_PATH"]) {
    const value = process.env[env];
    if (value && existsSync(value)) return value;
  }
  const candidates = [];
  try {
    const pinned = chromium.executablePath();
    if (pinned && existsSync(pinned)) candidates.push(pinned);
  } catch {
    // no pinned browser installed — scan the cache below
  }
  // Playwright's pinned revision can differ from the browser cached on the
  // host; pick the newest cached Chromium full build (or headless shell).
  const cacheDirs = [join(homedir(), ".cache/ms-playwright"), process.env.PLAYWRIGHT_BROWSERS_PATH].filter(Boolean);
  for (const cache of cacheDirs) {
    if (!existsSync(cache)) continue;
    const entries = readdirSync(cache).filter((name) => /^chromium/.test(name)).sort().reverse();
    for (const entry of entries) {
      for (const rel of [
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      ]) {
        const path = join(cache, entry, rel);
        if (existsSync(path)) candidates.push(path);
      }
    }
  }
  if (candidates.length) return candidates[0];
  throw new Error(
    "no Chromium executable found — install Playwright browsers or set GEV_CHROMIUM_EXECUTABLE",
  );
}

function parseCount(text) {
  const raw = String(text ?? "").trim();
  if (!raw || raw === "—" || raw === "-") return null;
  const match = raw.match(/^([\d.]+)\s*([KMB])?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const scale = { K: 1e3, M: 1e6, B: 1e9 }[String(match[2] || "").toUpperCase()] || 1;
  return Math.round(value * scale);
}

function attachDiagnostics(page, label, sink) {
  page.on("console", (msg) => {
    const text = msg.text().slice(0, 400);
    if (msg.type() === "error") sink.consoleErrors.push({ label, text });
    else if (msg.type() === "warning") sink.consoleWarnings.push({ label, text });
  });
  page.on("pageerror", (err) =>
    sink.pageErrors.push({ label, text: String(err?.message || err).slice(0, 400) }),
  );
  page.on("requestfailed", (req) => {
    const url = req.url().slice(0, 300);
    sink.failedRequests.push({ label, url, failure: req.failure()?.errorText || "failed" });
  });
  page.on("response", (res) => {
    const url = res.url();
    if (!url.includes("/api/")) return;
    try {
      const parsed = new URL(url);
      sink.apiCalls.push({
        label,
        path: parsed.pathname + (parsed.search ? "?" + parsed.search : ""),
        status: res.status(),
      });
    } catch {
      // ignore malformed URLs
    }
  });
}

/**
 * Per-cell luminance statistics on a screenshot: a rendered globe gives many
 * distinct cell means and real detail (std ≥ 6) across the viewport, a blank
 * canvas does not. Runs in a scratch page with a 2D canvas (no extra deps).
 */
async function pixelStats(context, pngBuffer) {
  const dataUrl = "data:image/png;base64," + pngBuffer.toString("base64");
  const probe = await context.newPage();
  try {
    await probe.setContent('<canvas id="c"></canvas>');
    return await probe.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.getElementById("c");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const cellsX = 12;
      const cellsY = 8;
      const cells = [];
      for (let cy = 0; cy < cellsY; cy++) {
        for (let cx = 0; cx < cellsX; cx++) {
          let sum = 0;
          let sumSq = 0;
          let n = 0;
          const x0 = Math.floor((cx * width) / cellsX);
          const x1 = Math.floor(((cx + 1) * width) / cellsX);
          const y0 = Math.floor((cy * height) / cellsY);
          const y1 = Math.floor(((cy + 1) * height) / cellsY);
          for (let y = y0; y < y1; y += 3) {
            for (let x = x0; x < x1; x += 3) {
              const i = (y * width + x) * 4;
              const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
              sum += lum;
              sumSq += lum * lum;
              n++;
            }
          }
          const mean = sum / n;
          const variance = sumSq / n - mean * mean;
          cells.push({ mean: Math.round(mean), std: Math.round(Math.sqrt(Math.max(0, variance))) });
        }
      }
      const lumas = cells.map((c) => c.mean);
      return {
        size: { width, height },
        cellCount: cells.length,
        distinctCellMeans: new Set(lumas).size,
        cellsWithDetail: cells.filter((c) => c.std >= 6).length,
        meanLuma: Math.round(lumas.reduce((a, b) => a + b, 0) / lumas.length),
        maxStd: Math.max(...cells.map((c) => c.std)),
      };
    }, dataUrl);
  } finally {
    await probe.close();
  }
}

async function readPageState(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector("#cesiumContainer canvas");
    return {
      hasCanvas: !!canvas,
      canvasSize: canvas ? { w: canvas.clientWidth, h: canvas.clientHeight } : null,
      title: document.getElementById("title-bar")?.innerText.replace(/\s+/g, " ").trim().slice(0, 80) || null,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
}

async function readLayerRows(page, ids) {
  return page.evaluate((layerIds) => {
    const out = {};
    for (const id of layerIds) {
      const row = document.querySelector(`#data-toggles [data-layer-id="${id}"]`);
      if (!row) {
        out[id] = null;
        continue;
      }
      out[id] = {
        meta: (row.querySelector(".data-toggle-meta")?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 220),
        count: (row.querySelector(".data-count")?.innerText || "").trim(),
        active: !!row.querySelector(".data-toggle-btn.active"),
      };
    }
    return out;
  }, ids);
}

async function ensureLayerOn(page, layerId) {
  return page.evaluate((id) => {
    const row = document.querySelector(`#data-toggles [data-layer-id="${id}"]`);
    if (!row) return "row-not-found";
    const btn = row.querySelector(".data-toggle-btn");
    if (!btn) return "button-not-found";
    if (btn.classList.contains("active")) return "already-on";
    btn.click();
    return "clicked";
  }, layerId);
}

async function openGlobe(browser, { width, height, mobile }, label, sink, outDir) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: !!mobile,
    hasTouch: !!mobile,
  });
  const page = await context.newPage();
  attachDiagnostics(page, label, sink);
  // External imagery/TLEs need a moment; software GL needs longer to paint.
  await page.goto(sink.baseUrl + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page
    .waitForFunction(() => !!document.querySelector("#cesiumContainer canvas"), { timeout: 60000 })
    .catch(() => null);
  await page.waitForTimeout(15000);
  const state = await readPageState(page);
  const shotPath = join(outDir, `${label}-globe.png`);
  const buffer = await page.screenshot({ path: shotPath });
  const pixels = await pixelStats(context, buffer);
  return { context, page, state: { ...state, screenshot: shotPath, pixels } };
}

async function pollLayer(page, layerId, predicate, { attempts = 8, intervalMs = 2500 } = {}) {
  let row = null;
  for (let i = 0; i < attempts; i++) {
    const rows = await readLayerRows(page, [layerId]);
    row = rows[layerId];
    if (row && predicate(row)) return { row, settled: true, waitedMs: (i + 1) * intervalMs };
    await page.waitForTimeout(intervalMs);
  }
  return { row, settled: false, waitedMs: attempts * intervalMs };
}

async function fetchJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON response
    }
    return { status: res.status, json, text: text.slice(0, 300) };
  } catch (err) {
    return { status: null, json: null, text: String(err?.message || err) };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(JSON.stringify({ ok: false, error: args.error }, null, 2));
    process.exit(1);
  }
  const baseUrl = checkedUrl(args.url).replace(/\/+$/, "");
  const outDir = checkedOutputPath(args.out, [REPO_ROOT, tmpdir()], "output dir");
  mkdirSync(outDir, { recursive: true });

  const executablePath = findChromiumExecutable();
  const sink = {
    baseUrl,
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    failedRequests: [],
    apiCalls: [],
  };
  const layers = {};
  const checks = [];
  const addCheck = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--no-sandbox",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
    ],
  });

  let fatal = null;
  const viewports = { desktop: null, mobile: null };
  try {
    // ---- Desktop: render, satellite basemap, search, aircraft + satellites --
    const desktop = await openGlobe(
      browser,
      { width: 1440, height: 900, mobile: false },
      "desktop",
      sink,
      outDir,
    );
    const page = desktop.page;
    const dPix = desktop.state.pixels;
    viewports.desktop = desktop.state;

    addCheck("globe.render.desktop", desktop.state.hasCanvas && dPix.cellsWithDetail >= 30, {
      hasCanvas: desktop.state.hasCanvas,
      cellsWithDetail: `${dPix.cellsWithDetail}/${dPix.cellCount}`,
      distinctCellMeans: dPix.distinctCellMeans,
      maxStd: dPix.maxStd,
    });
    addCheck("satellite_basemap.desktop", dPix.cellsWithDetail >= 30 && dPix.distinctCellMeans >= 8, {
      note: "Esri World Imagery draws on the Cesium canvas (pixel detail above)",
      cellsWithDetail: dPix.cellsWithDetail,
      distinctCellMeans: dPix.distinctCellMeans,
    });
    addCheck(
      "layout.noHorizontalOverflow.desktop",
      desktop.state.scrollWidth <= desktop.state.clientWidth + 1,
      { scrollWidth: desktop.state.scrollWidth, clientWidth: desktop.state.clientWidth },
    );

    // Open search, keyless: type "Tokyo" + Enter, expect /api/geocode 200.
    await page.evaluate(() => {
      const input = document.getElementById("location-search");
      if (!input) return;
      input.classList.add("expanded");
      input.style.display = "block";
      input.focus();
      input.value = "Tokyo";
    });
    const geocodeResponsePromise = page
      .waitForResponse(
        (res) => res.url().includes("/api/geocode") && !res.url().includes("/reverse"),
        { timeout: 30000 },
      )
      .catch(() => null);
    await page.evaluate(() => {
      const input = document.getElementById("location-search");
      if (!input) return;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const geocodeResponse = await geocodeResponsePromise;
    await page.waitForTimeout(9000);
    let geocodeBody = "";
    if (geocodeResponse) {
      geocodeBody = await geocodeResponse.text().catch(() => "");
    }
    const search = await page.evaluate(() => {
      const active =
        document.getElementById("active-location-name") ||
        document.querySelector(".location-mini-status") ||
        document.querySelector(".location-status");
      return {
        locationText: active ? active.innerText.replace(/\s+/g, " ").trim().slice(0, 160) : null,
        bodyMentionsTokyo: /tokyo/i.test(document.body.innerText || ""),
      };
    });
    await page.screenshot({ path: join(outDir, "desktop-after-search.png") }).catch(() => {});
    const searchOk =
      !!geocodeResponse &&
      geocodeResponse.status() === 200 &&
      (search.bodyMentionsTokyo || /tokyo/i.test(search.locationText || ""));
    addCheck("search.keyless", searchOk, {
      geocodeStatus: geocodeResponse ? geocodeResponse.status() : null,
      geocodeBody: geocodeBody.slice(0, 200),
      ...search,
    });

    // Keyless what/who search. Two queries, one invariant: a query the open
    // search cannot place as a PLACE must still be ANSWERED — never the old
    // "Location not found" toast.
    //   - "OpenAI": an entity /api/wiki answers with no coordinate (Wikidata
    //     Q21708200, lat/lon null). Nominatim also knows the Manhattan office,
    //     so the live path may answer it as a place and fly there instead.
    //   - "Riemann hypothesis": a mathematical conjecture the place geocoder
    //     cannot place, so the /api/wiki fallback decides it — an INFORMATION
    //     hit: the toast carries the entity label plus the clickable source
    //     link (`#toast.link`) and the camera does not move.
    // The check fails if either query says "Location not found", if an
    // information hit does not render as a link, if it moves the camera, or if
    // neither query exercised the information-hit branch at all.
    const searchInfoQuery = async (query) => {
      const apiCalls = [];
      const collect = (res) => {
        const url = res.url();
        if (url.includes("/api/wiki") || (url.includes("/api/geocode") && !url.includes("/reverse"))) {
          apiCalls.push(`${res.status()} ${url.replace(/^https?:\/\/[^/]+/, "")}`.slice(0, 200));
        }
      };
      const readCamera = () => page.evaluate(() => {
        const position = window.__godsEyeView?.viewer?.camera?.positionWC;
        return position ? [position.x, position.y, position.z] : null;
      });
      page.on("response", collect);
      const cameraBefore = await readCamera();
      // Drop any toast left over from the previous search so the poll below
      // cannot read a stale one.
      await page.evaluate((value) => {
        const toast = document.getElementById("toast");
        if (toast) {
          toast.classList.remove("visible", "link");
          toast.textContent = "";
        }
        const input = document.getElementById("location-search");
        if (!input) return;
        input.value = value;
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      }, query);
      const needle = new RegExp(query.split(/\s+/)[0], "i");
      let observed = null;
      try {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          observed = await page.evaluate(() => {
            const toast = document.getElementById("toast");
            const text = toast ? toast.textContent.replace(/\s+/g, " ").trim() : "";
            const readout = document.getElementById("location-mini-city");
            return {
              toast: text.slice(0, 200),
              toastVisible: !!toast && toast.classList.contains("visible"),
              toastIsLink: !!toast && toast.classList.contains("link"),
              notFound: /location not found/i.test(text),
              readout: readout ? readout.innerText.replace(/\s+/g, " ").trim().slice(0, 160) : null,
            };
          });
          if (observed.toastVisible || observed.notFound || needle.test(observed.readout || "")) break;
          await page.waitForTimeout(500);
        }
      } finally {
        page.off("response", collect);
      }
      const cameraAfter = await readCamera();
      const cameraMovedM = cameraBefore && cameraAfter
        ? Math.round(Math.hypot(
          cameraAfter[0] - cameraBefore[0],
          cameraAfter[1] - cameraBefore[1],
          cameraAfter[2] - cameraBefore[2],
        ))
        : null;
      return {
        query,
        via: apiCalls.some((call) => call.includes("/api/wiki")) ? "wiki-info-hit" : "geocode-place",
        apiCalls: apiCalls.slice(-4),
        cameraMovedM,
        ...observed,
      };
    };
    const answeredSearch = (hit) => {
      if (hit.notFound) return false;
      const needle = new RegExp(hit.query.split(/\s+/)[0], "i");
      if (hit.via === "wiki-info-hit") {
        return hit.toastVisible && hit.toastIsLink && needle.test(hit.toast)
          && (hit.cameraMovedM === null || hit.cameraMovedM < 1000);
      }
      return needle.test(hit.readout || "") || needle.test(hit.toast || "");
    };
    const openaiSearch = await searchInfoQuery("OpenAI");
    await page.screenshot({ path: join(outDir, "desktop-after-openai-search.png") }).catch(() => {});
    const conjectureSearch = await searchInfoQuery("Riemann hypothesis");
    const infoHitExercised = [openaiSearch, conjectureSearch].some((hit) => hit.via === "wiki-info-hit");
    addCheck(
      "search.wiki_info",
      answeredSearch(openaiSearch) && answeredSearch(conjectureSearch) && infoHitExercised,
      { infoHitExercised, openaiSearch, conjectureSearch },
    );

    // Aircraft + satellites layers.
    const flightToggle = await ensureLayerOn(page, "flights");
    const satToggle = await ensureLayerOn(page, "satellites");
    await page.waitForTimeout(4000);
    const flights = await pollLayer(
      page,
      "flights",
      (row) => (parseCount(row.count) ?? 0) > 0 && !/unavailable/i.test(row.meta),
    );
    const sats = await pollLayer(
      page,
      "satellites",
      (row) => (parseCount(row.count) ?? 0) > 0 && !/unavailable/i.test(row.meta),
    );
    layers.flights = { toggle: flightToggle, ...flights };
    layers.satellites = { toggle: satToggle, ...sats };
    addCheck(
      "layer.aircraft",
      !!flights.row && flights.settled && (parseCount(flights.row.count) ?? 0) > 0,
      flights.row,
    );
    addCheck(
      "layer.satellites",
      !!sats.row && sats.settled && (parseCount(sats.row.count) ?? 0) > 0,
      sats.row,
    );
    await page.screenshot({ path: join(outDir, "desktop-layers-on.png") }).catch(() => {});
    await desktop.context.close();

    // ---- Vessels / tankers: fresh page, only this layer (software GL starves
    // the main thread when everything is on and the AIS fetch times out). -----
    const vesselsPage = await openGlobe(
      browser,
      { width: 1280, height: 800, mobile: false },
      "vessels",
      sink,
      outDir,
    );
    const vesselToggle = await ensureLayerOn(vesselsPage.page, "ais-live-vessels");
    const vessels = await pollLayer(
      vesselsPage.page,
      "ais-live-vessels",
      (row) => (parseCount(row.count) ?? 0) > 0 && !/unavailable/i.test(row.meta),
      { attempts: 8, intervalMs: 3000 },
    );
    layers.vessels = { toggle: vesselToggle, ...vessels };
    await vesselsPage.page
      .screenshot({ path: join(outDir, "vessels-only.png") })
      .catch(() => {});
    await vesselsPage.context.close();

    const ais = await fetchJson(`${baseUrl}/api/ais-live`);
    const aisRows = Array.isArray(ais.json?.rows) ? ais.json.rows.length : 0;
    const aisSourceLabel = String(ais.json?.sourceLabel || ais.json?.source || "");
    const aisOk =
      ais.status === 200 &&
      aisRows > 0 &&
      /digitraffic|openwaters|pelyr/i.test(aisSourceLabel) &&
      !/unavailable/i.test(aisSourceLabel);
    layers.vessels.api = {
      status: ais.status,
      rows: aisRows,
      sourceLabel: aisSourceLabel,
      statusFlag: ais.json?.status ?? null,
      error: ais.json?.error ?? null,
    };
    addCheck("layer.vessels.api", aisOk, layers.vessels.api);
    // Honest coverage boundary: on a keyless run (/api/ais-live carries
    // coverage.keyless === true) the vessel row must state that the feed covers
    // the Baltic Sea only and that wider coverage needs OPENWATERS_API_TOKEN — a pan
    // to the Gulf of Mexico / Red Sea / South China Sea cannot read as "no
    // ships anywhere". A keyed Open Waters run has no keyless coverage limit: skip.
    const aisCoverage = ais.json?.coverage && typeof ais.json.coverage === "object" ? ais.json.coverage : null;
    const aisKeyless = aisCoverage?.keyless === true;
    const vesselMeta = String(vessels.row?.meta || "");
    const coverageShown = /Baltic Sea only/i.test(vesselMeta) && /OPENWATERS_API_TOKEN/i.test(vesselMeta);
    layers.vessels.coverage = {
      keyless: aisKeyless,
      coverageRegion: aisCoverage?.region ?? null,
      meta: vesselMeta.slice(0, 200),
    };
    addCheck(
      "layer.vessels.coverage",
      aisKeyless ? coverageShown : true,
      layers.vessels.coverage,
    );
    addCheck(
      "layer.vessels.ui",
      !!vessels.row && vessels.settled && (parseCount(vessels.row.count) ?? 0) > 0,
      vessels.row,
    );

    // ---- Mobile render + overflow ------------------------------------------
    const mobile = await openGlobe(
      browser,
      { width: 390, height: 844, mobile: true },
      "mobile",
      sink,
      outDir,
    );
    const mPix = mobile.state.pixels;
    viewports.mobile = mobile.state;
    addCheck("globe.render.mobile", mobile.state.hasCanvas && mPix.cellsWithDetail >= 30, {
      hasCanvas: mobile.state.hasCanvas,
      cellsWithDetail: `${mPix.cellsWithDetail}/${mPix.cellCount}`,
      distinctCellMeans: mPix.distinctCellMeans,
      maxStd: mPix.maxStd,
    });
    addCheck(
      "layout.noHorizontalOverflow.mobile",
      mobile.state.scrollWidth <= mobile.state.clientWidth + 1,
      { scrollWidth: mobile.state.scrollWidth, clientWidth: mobile.state.clientWidth },
    );
    await mobile.context.close();
  } catch (err) {
    fatal = String(err?.stack || err).slice(0, 1500);
  } finally {
    await browser.close();
  }
  if (fatal) addCheck("fatal", false, fatal);

  // ---- Console / page-error classification ---------------------------------
  // Every console error is app code: the product build injects no third-party
  // script, so there is no platform chrome to attribute failures to.
  const platformChromeWarnings = [];
  const appConsoleErrors = sink.consoleErrors;
  const apiFailed = sink.failedRequests.filter((r) => r.url.startsWith(baseUrl) && /\/api\//.test(r.url));
  addCheck("console.noPageErrors", sink.pageErrors.length === 0, sink.pageErrors);
  addCheck("console.noAppErrors", appConsoleErrors.length === 0, {
    appConsoleErrors,
    platformChromeWarnings: platformChromeWarnings.length,
  });
  addCheck("network.noFailedApiRequests", apiFailed.length === 0, apiFailed);

  // ---- API call summary + report -------------------------------------------
  const apiSummary = {};
  for (const call of sink.apiCalls) {
    const key = `${call.status} ${call.path.split("?")[0]}`;
    apiSummary[key] = (apiSummary[key] || 0) + 1;
  }

  const failed = checks.filter((c) => !c.ok);
  const report = {
    ok: failed.length === 0,
    baseUrl,
    ranAt: new Date().toISOString(),
    outDir,
    checks,
    failed: failed.map((c) => c.name),
    layers,
    viewports,
    apiSummary,
    consoleErrors: appConsoleErrors,
    platformChrome: {
      warnings: platformChromeWarnings,
      failedRequests: [],
    },
    consoleWarnings: sink.consoleWarnings.slice(0, 20),
    pageErrors: sink.pageErrors,
    failedRequests: sink.failedRequests,
    fatal,
  };
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        ok: report.ok,
        baseUrl,
        outDir,
        passed: checks.filter((c) => c.ok).length,
        failed: failed.map((c) => ({ name: c.name, detail: c.detail })),
        checks: checks.map((c) => `${c.ok ? "PASS" : "FAIL"} ${c.name}`),
      },
      null,
      2,
    ),
  );
  process.exit(report.ok ? 0 : 1);
}

await main();
