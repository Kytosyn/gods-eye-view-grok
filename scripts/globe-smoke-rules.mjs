/**
 * Pure rules for scripts/globe-smoke.mjs — unit-testable without a browser.
 *
 * The product build carries no sandbox / Grok App Builder chrome (CoS review
 * cycle 1, card t_75efc41f), so a request to grok.com or /__grok/ is a
 * regression, not platform noise, and every console error is a failure (CoS
 * review cycle 2, card t_01991f70). No exemption path exists.
 */
import { APP_NAME, MANIFEST_PATH } from "./pwa-chrome-shared.mjs";

export { APP_NAME, MANIFEST_PATH };
export const GROK_MANIFEST_PATH = "/__grok/manifest.webmanifest";

/** True when a request URL targets Grok platform chrome (grok.com or /__grok/). */
export function isGrokRequestUrl(url) {
  const value = String(url ?? "");
  return /grok\.com/i.test(value) || value.includes("/__grok/");
}

/** The recorded page requests that must never appear in a run. */
export function grokRequests(requests) {
  return (requests ?? []).filter((entry) => isGrokRequestUrl(entry?.url));
}

/** Verdict for GET /manifest.webmanifest: JSON named "God's Eye View". */
export function manifestIdentity(manifest) {
  const name = manifest?.name ?? null;
  const shortName = manifest?.short_name ?? null;
  return {
    ok: name === APP_NAME && shortName === APP_NAME,
    name,
    short_name: shortName,
  };
}
