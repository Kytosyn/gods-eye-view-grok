/**
 * Pure classification rules for the Stage 5 polish checks in
 * scripts/globe-smoke.mjs. Kept out of the browser script so the thresholds
 * and verdicts are unit-tested without a browser.
 *
 * @module polish-rules
 */

/** WCAG 2.2 AA target size minimum (2.5.8), CSS px. */
export const MIN_TOUCH_TARGET_PX = 24;

/** Visible mobile text below this size is illegible on a 390px phone. */
export const MIN_MOBILE_TEXT_PX = 8;

/** The attribution lightbox lists every registered data source. */
export const LIGHTBOX_MIN_ITEMS = 20;

/** Lightbox list type must stay readable (style.css sets 12px). */
export const LIGHTBOX_MIN_FONT_PX = 12;

/**
 * Visible interactive controls smaller than the minimum in either dimension.
 * @param {Array<{label:string, w:number, h:number}>} targets
 * @param {number} [min]
 */
export function smallTouchTargets(targets = [], min = MIN_TOUCH_TARGET_PX) {
  return targets
    .filter((t) => !(Number(t.w) >= min && Number(t.h) >= min))
    .map((t) => ({ label: String(t.label || "").slice(0, 60), w: t.w, h: t.h }));
}

/**
 * An accessible name comes from aria-label, aria-labelledby, visible text, a
 * title, or a wrapped <label>/<img alt>. Empty/whitespace strings do not count.
 * @param {{ariaLabel?:string, labelledByText?:string, text?:string, title?:string, imgAlt?:string}} control
 */
export function hasAccessibleName(control = {}) {
  const has = (v) => typeof v === "string" && v.trim().length > 0;
  return (
    has(control.ariaLabel) ||
    has(control.labelledByText) ||
    has(control.text) ||
    has(control.title) ||
    has(control.imgAlt)
  );
}

/**
 * Visible leaf text nodes smaller than the readable minimum.
 * @param {Array<{label:string, fs:number, text?:string}>} leaves
 * @param {number} [minPx]
 */
export function tinyMobileText(leaves = [], minPx = MIN_MOBILE_TEXT_PX) {
  return leaves
    .filter((l) => Number.isFinite(Number(l.fs)) && Number(l.fs) < minPx)
    .map((l) => ({ label: String(l.label || "").slice(0, 40), fs: Number(l.fs), text: String(l.text || "").slice(0, 24) }));
}

/**
 * HUD elements whose box extends past the viewport (text clipped by the edge).
 * @param {Array<{cls:string, left:number, right:number}>} items
 * @param {number} viewportWidth
 */
export function hudOverflow(items = [], viewportWidth) {
  return items
    .filter((i) => Number(i.right) > Number(viewportWidth) + 1 || Number(i.left) < -1)
    .map((i) => ({ cls: String(i.cls || "").slice(0, 40), left: i.left, right: i.right }));
}

/**
 * The opened attribution lightbox must be visible, list every credit at a
 * readable size, and include the Esri basemap + OpenSky credits.
 * @param {{visible:boolean, items:number, fontSizePx:number, hasEsri:boolean, hasOpenSky:boolean}} m
 */
export function classifyCreditLightbox({ visible, items, fontSizePx, hasEsri, hasOpenSky } = {}) {
  const n = Number(items) || 0;
  const font = Number(fontSizePx) || 0;
  const ok =
    Boolean(visible) &&
    n >= LIGHTBOX_MIN_ITEMS &&
    font >= LIGHTBOX_MIN_FONT_PX &&
    Boolean(hasEsri) &&
    Boolean(hasOpenSky);
  return { ok, visible: Boolean(visible), items: n, fontSizePx: font, hasEsri: Boolean(hasEsri), hasOpenSky: Boolean(hasOpenSky) };
}

/**
 * The on-globe credit line must show the Esri notice and stay inside the
 * viewport.
 * @param {{text:string, visible:boolean, withinViewport:boolean}} m
 */
export function classifyEsriNotice({ text, visible, withinViewport } = {}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const ok = Boolean(visible) && /Esri/i.test(clean) && Boolean(withinViewport);
  return { ok, visible: Boolean(visible), withinViewport: Boolean(withinViewport), text: clean.slice(0, 120) };
}

/**
 * A layer row whose feed failed must say UNAVAILABLE with a reason and must
 * not still read "never" (the not-yet-loaded state).
 * @param {string} metaText — ".data-toggle-meta" row text
 */
export function isHonestUnavailableState(metaText) {
  const text = String(metaText || "");
  const unavailable = /unavailable/i.test(text);
  const reason = /(upstream_unavailable|unreachable|http \d{3}|timeout|error|failed)/i.test(text);
  const never = /\bnever\b/i.test(text);
  return unavailable && reason && !never;
}
