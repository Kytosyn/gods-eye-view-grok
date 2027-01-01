// @ts-nocheck
/**
 * Version-pinned Cesium static asset base path.
 *
 * `public/cesium` is generated at build time from `node_modules/cesium` under
 * `/cesium/<cesium-package-version>/`, so upgrading Cesium changes every asset
 * URL and the `immutable` cache header on that tree can never serve a mixed
 * old/new set of files. `vite.config.ts` injects `__GEV_CESIUM_VERSION__` and
 * `__GEV_CESIUM_BASE_URL__` from `node_modules/cesium/package.json` (never a
 * hand-copied literal). Outside a Vite build (plain `node --test`) the
 * `typeof` guards below leave the constants empty and the pure helpers are
 * called with an explicit version.
 */

export const CESIUM_VERSION =
  typeof __GEV_CESIUM_VERSION__ !== 'undefined' ? String(__GEV_CESIUM_VERSION__) : '';

export const CESIUM_BASE_URL =
  typeof __GEV_CESIUM_BASE_URL__ !== 'undefined' ? String(__GEV_CESIUM_BASE_URL__) : '/cesium/';

/** `/cesium/<version>` (no trailing slash) — the asset directory name. */
export function cesiumBasePath(version) {
  const v = String(version ?? '').trim();
  return v ? `/cesium/${v}` : '/cesium';
}

/** `/cesium/<version>/` — the trailing-slash base Cesium appends files to. */
export function cesiumBaseUrl(version) {
  return `${cesiumBasePath(version)}/`;
}
