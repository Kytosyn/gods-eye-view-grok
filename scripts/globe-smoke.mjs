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
 *      overflow, no page errors and no app console errors,
 *   7. attribution: the on-globe Esri notice is visible inside the viewport and
 *      the "Data attribution" lightbox opens, lists every credit legibly and
 *      closes again (Stage 5 polish),
 *   8. mobile 390×844 polish: every visible control is at least 24×24 px, the
 *      intelligence HUD stays inside the viewport, no visible text is under
 *      8px, and every visible control has an accessible name,
 *   9. a blocked aircraft feed surfaces an honest "UNAVAILABLE · <reason>" row
 *      instead of an empty "never" row.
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
import {
  classifyCreditLightbox,
  classifyEsriNotice,
  hasAccessibleName,
  hudOverflow,
  isHonestUnavailableState,
  smallTouchTargets,
  tinyMobileText,
} from "./polish-rules.mjs";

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

/**
 * Read the attribution surfaces: the on-globe credit line and the
 * "Data attribution" lightbox (opened, measured, then closed again).
 */
async function readAttribution(page) {
  return page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const container = document.getElementById("cesium-credits");
    const inner = container?.querySelector(".cesium-widget-credits") || container;
    const style = inner ? getComputedStyle(inner) : null;
    const rect = inner ? inner.getBoundingClientRect() : null;
    const lineText = (container?.innerText || "").replace(/\s+/g, " ").trim();
    const lineVisible =
      !!inner &&
      !!style &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity) > 0 &&
      !!rect &&
      rect.width > 0 &&
      rect.height > 0;
    const withinViewport =
      !!rect &&
      rect.left >= -1 &&
      rect.right <= window.innerWidth + 1 &&
      rect.top >= -1 &&
      rect.bottom <= window.innerHeight + 1;
    const link = container?.querySelector(".cesium-credit-expand-link");
    let lightbox = { visible: false };
    let closed = false;
    if (link) {
      link.click();
      await wait(600);
      const lb = document.querySelector(".cesium-credit-lightbox");
      const overlay = document.querySelector(".cesium-credit-lightbox-overlay");
      const list = document.querySelector(".cesium-credit-lightbox > ul");
      const lbRect = lb ? lb.getBoundingClientRect() : null;
      const overlayStyle = overlay ? getComputedStyle(overlay) : null;
      const listText = list?.innerText || "";
      lightbox = {
        visible:
          !!overlay &&
          !!overlayStyle &&
          overlayStyle.display !== "none" &&
          overlayStyle.visibility !== "hidden" &&
          !!lbRect &&
          lbRect.width >= 200 &&
          lbRect.height >= 200,
        items: list ? list.children.length : 0,
        fontSizePx: list ? parseFloat(getComputedStyle(list).fontSize) : 0,
        hasEsri: /esri/i.test(listText),
        hasOpenSky: /opensky/i.test(listText),
      };
      const close = document.querySelector(".cesium-credit-lightbox .cesium-credit-lightbox-close");
      if (close) {
        close.click();
        await wait(400);
        const after = document.querySelector(".cesium-credit-lightbox-overlay");
        closed = link.getAttribute("aria-expanded") === "false" && (!after || getComputedStyle(after).display === "none");
      }
    }
    return { lineText, lineVisible, withinViewport, linkFound: !!link, lightbox, closed };
  });
}

/**
 * Mobile polish measurements: visible controls (with name fields + box size),
 * visible leaf text sizes, and HUD boxes after turning the HUD on. The data
 * panel is expanded first so its per-layer toggles are measured too.
 */
async function readMobilePolish(page) {
  return page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const vw = window.innerWidth;
    const visible = (el) => {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < vw;
    };
    document.getElementById("data-panel")?.classList.remove("collapsed");
    const hud = document.getElementById("intel-hud");
    if (hud && !hud.classList.contains("active")) {
      document.getElementById("hud-toggle")?.click();
    }
    await wait(900);
    const controls = [...document.querySelectorAll("button, a[href], input, select, [role=button], [role=tab], [role=switch], [tabindex='0']")]
      .filter(visible)
      .map((el) => {
        const labelOwner = el.closest("label");
        // A wrapped input is hit through its <label>; measure the label box.
        const boxEl = labelOwner && el.tagName === "INPUT" ? labelOwner : el;
        const rect = boxEl.getBoundingClientRect();
        const labelledby = el.getAttribute("aria-labelledby") || "";
        const labelledByText = labelledby
          ? labelledby
              .split(/\s+/)
              .map((id) => document.getElementById(id)?.textContent || "")
              .join(" ")
              .trim()
          : (labelOwner?.textContent || "").trim().slice(0, 80);
        return {
          label: el.id || String(el.className || "").slice(0, 40) || el.tagName,
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          ariaLabel: el.getAttribute("aria-label") || "",
          labelledByText,
          text: (el.innerText || el.textContent || "").trim().slice(0, 60),
          title: el.getAttribute("title") || "",
          imgAlt: el.querySelector("img[alt]")?.getAttribute("alt") || "",
        };
      });
    const leaves = [...document.querySelectorAll("body *")]
      .filter((el) => el.children.length === 0 && (el.textContent || "").trim().length > 0 && visible(el))
      .map((el) => ({
        label: el.id || String(el.className || "").slice(0, 30) || el.tagName,
        fs: parseFloat(getComputedStyle(el).fontSize),
        text: (el.textContent || "").trim().slice(0, 30),
      }));
    const hudActive = !!hud?.classList.contains("active");
    const hudBoxes = hudActive
      ? [...hud.querySelectorAll("*")]
          .filter(visible)
          .map((el) => {
            const rect = el.getBoundingClientRect();
            return { cls: String(el.className || "").slice(0, 40), left: Math.round(rect.left), right: Math.round(rect.right) };
          })
      : [];
    return { vw, hudActive, controls, leaves, hudBoxes };
  });
}

/**
 * Block `/api/opensky` in the browser and read the flights layer row: a feed
 * outage must surface as an honest UNAVAILABLE row with a reason. This page is
 * deliberately isolated from the clean-console sink — the failed upstream is
 * the point of the check.
 */
async function readBlockedFeedRow(browser, baseUrl, outDir) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.route("**/api/opensky**", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "upstream_unavailable", degraded: true, retryAfterSeconds: 30 }),
    }),
  );
  await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page
    .waitForFunction(() => !!document.querySelector("#cesiumContainer canvas"), { timeout: 60000 })
    .catch(() => null);
  await page.waitForTimeout(8000);
  const toggle = await ensureLayerOn(page, "flights");
  const row = await pollLayer(page, "flights", (r) => isHonestUnavailableState(r.meta), {
    attempts: 6,
    intervalMs: 2500,
  });
  await page.screenshot({ path: join(outDir, "blocked-feed-flights.png") }).catch(() => {});
  await context.close();
  return { toggle, ...row };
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
    // Attribution (Stage 5): the on-globe Esri notice must be visible inside
    // the viewport, and the "Data attribution" lightbox must open, list every
    // registered credit at a readable size, and close again.
    const attribution = await readAttribution(page);
    const esriNotice = classifyEsriNotice({
      text: attribution.lineText,
      visible: attribution.lineVisible,
      withinViewport: attribution.withinViewport,
    });
    addCheck("attribution.esriNotice", esriNotice.ok, esriNotice);
    const lightbox = {
      ...classifyCreditLightbox(attribution.lightbox),
      linkFound: attribution.linkFound,
      closed: attribution.closed,
    };
    addCheck("attribution.lightbox", lightbox.ok && attribution.closed, lightbox);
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
    // Mobile polish (Stage 5): touch targets, HUD inside the viewport, legible
    // text, accessible names — measured with the data panel and HUD open.
    const polish = await readMobilePolish(mobile.page);
    const tooSmall = smallTouchTargets(polish.controls);
    addCheck("layout.touchTargets.mobile", polish.controls.length >= 15 && tooSmall.length === 0, {
      visibleControls: polish.controls.length,
      tooSmall: tooSmall.slice(0, 12),
    });
    const hudOutside = polish.hudActive ? hudOverflow(polish.hudBoxes, polish.vw) : [];
    addCheck("layout.hudWithinViewport.mobile", polish.hudActive && hudOutside.length === 0, {
      hudActive: polish.hudActive,
      hudBoxes: polish.hudBoxes.length,
      outside: hudOutside.slice(0, 12),
    });
    const tinyText = tinyMobileText(polish.leaves);
    addCheck("a11y.tinyText.mobile", tinyText.length === 0, {
      leaves: polish.leaves.length,
      tooSmall: tinyText.slice(0, 12),
    });
    const unnamed = polish.controls.filter((c) => !hasAccessibleName(c)).map((c) => c.label);
    addCheck("a11y.controlNames.mobile", unnamed.length === 0, {
      visibleControls: polish.controls.length,
      unnamed: unnamed.slice(0, 12),
    });
    await mobile.context.close();

    // Error state (Stage 5): a blocked aircraft feed must surface an honest
    // UNAVAILABLE row with a reason, not an empty "never" row.
    const blockedFeed = await readBlockedFeedRow(browser, baseUrl, outDir);
    addCheck(
      "feed.errorState.honest",
      !!blockedFeed.row && blockedFeed.settled && isHonestUnavailableState(blockedFeed.row.meta),
      blockedFeed,
    );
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
