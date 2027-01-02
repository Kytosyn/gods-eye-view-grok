/**
 * polish-rules unit tests (Stage 5): touch targets, accessible names, tiny
 * mobile text, HUD clipping, attribution lightbox/Esri notice and honest
 * unavailable feed rows.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyCreditLightbox,
  classifyEsriNotice,
  hasAccessibleName,
  hudOverflow,
  isHonestUnavailableState,
  smallTouchTargets,
  tinyMobileText,
  LIGHTBOX_MIN_ITEMS,
  MIN_TOUCH_TARGET_PX,
} from "./polish-rules.mjs";

test("smallTouchTargets flags controls under the minimum in either dimension", () => {
  const small = smallTouchTargets([
    { label: "ok", w: 28, h: 28 },
    { label: "short", w: 43, h: 22 },
    { label: "narrow", w: 20, h: 20 },
    { label: "edge", w: MIN_TOUCH_TARGET_PX, h: MIN_TOUCH_TARGET_PX },
  ]);
  assert.deepEqual(small.map((s) => s.label), ["short", "narrow"]);
  assert.deepEqual(smallTouchTargets([]), []);
});

test("hasAccessibleName accepts aria-label, labelledby, text, title or img alt", () => {
  assert.equal(hasAccessibleName({ ariaLabel: "Clear selected data layers" }), true);
  assert.equal(hasAccessibleName({ text: "OFF" }), true);
  assert.equal(hasAccessibleName({ title: "Collapse panel" }), true);
  assert.equal(hasAccessibleName({ labelledByText: "Don't show this again" }), true);
  assert.equal(hasAccessibleName({ imgAlt: "Cesium ion" }), true);
  assert.equal(hasAccessibleName({ ariaLabel: "   ", text: "" }), false);
  assert.equal(hasAccessibleName({}), false);
});

test("tinyMobileText keeps only visible leaf text under 8px", () => {
  const tiny = tinyMobileText([
    { label: "voice-detail", fs: 6.24, text: "VOICE STANDBY" },
    { label: "panel-title", fs: 8, text: "SCENES" },
    { label: "hud", fs: 9, text: "LOCAL" },
    { label: "broken", fs: NaN, text: "?" },
  ]);
  assert.deepEqual(tiny.map((t) => t.label), ["voice-detail"]);
});

test("hudOverflow flags HUD boxes past the right edge or left of the viewport", () => {
  const overflow = hudOverflow(
    [
      { cls: "hud-corner hud-top-left", left: 16, right: 463 },
      { cls: "hud-bottom-right", left: 300, right: 374 },
      { cls: "off-left", left: -4, right: 60 },
    ],
    390,
  );
  assert.deepEqual(overflow.map((o) => o.cls), ["hud-corner hud-top-left", "off-left"]);
  assert.deepEqual(hudOverflow([{ cls: "fits", left: 0, right: 390 }], 390), []);
});

test("classifyCreditLightbox needs visibility, all credits, readable font and Esri + OpenSky", () => {
  const good = { visible: true, items: LIGHTBOX_MIN_ITEMS + 8, fontSizePx: 12, hasEsri: true, hasOpenSky: true };
  assert.equal(classifyCreditLightbox(good).ok, true);
  assert.equal(classifyCreditLightbox({ ...good, visible: false }).ok, false);
  assert.equal(classifyCreditLightbox({ ...good, items: LIGHTBOX_MIN_ITEMS - 1 }).ok, false);
  assert.equal(classifyCreditLightbox({ ...good, fontSizePx: 9 }).ok, false);
  assert.equal(classifyCreditLightbox({ ...good, hasEsri: false }).ok, false);
  assert.equal(classifyCreditLightbox({ ...good, hasOpenSky: false }).ok, false);
  assert.equal(classifyCreditLightbox().ok, false);
});

test("classifyEsriNotice requires visible Esri text inside the viewport", () => {
  assert.equal(classifyEsriNotice({ text: "Powered by Esri Data attribution", visible: true, withinViewport: true }).ok, true);
  assert.equal(classifyEsriNotice({ text: "Powered by Esri", visible: true, withinViewport: false }).ok, false);
  assert.equal(classifyEsriNotice({ text: "Powered by Esri", visible: false, withinViewport: true }).ok, false);
  assert.equal(classifyEsriNotice({ text: "Data attribution", visible: true, withinViewport: true }).ok, false);
});

test("isHonestUnavailableState accepts a labelled failure, rejects never/loaded rows", () => {
  assert.equal(
    isHonestUnavailableState("UNAVAILABLE · OpenSky Network · upstream_unavailable · retry 17s · worldwide upstream snapshot"),
    true,
  );
  assert.equal(isHonestUnavailableState("UNAVAILABLE · CelesTrak · CelesTrak unreachable"), true);
  assert.equal(isHonestUnavailableState("UNAVAILABLE · Launch Library 2 · HTTP 503"), true);
  assert.equal(isHonestUnavailableState("OpenSky Network · never"), false);
  assert.equal(isHonestUnavailableState("UNAVAILABLE · OpenSky Network · never"), false);
  assert.equal(isHonestUnavailableState("UNAVAILABLE"), false);
  assert.equal(isHonestUnavailableState("LIVE · OpenSky Network · just now"), false);
  assert.equal(isHonestUnavailableState(""), false);
});
