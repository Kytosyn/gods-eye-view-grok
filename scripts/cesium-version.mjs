/**
 * Cesium package version lookup shared by the build config and the deploy
 * checks. The version always comes from `node_modules/cesium/package.json`,
 * so a Cesium upgrade changes the `/cesium/<version>/` asset path without
 * anyone editing a literal.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function readCesiumVersion(repoRoot = REPO_ROOT) {
  const pkgPath = join(repoRoot, "node_modules/cesium/package.json");
  let version = "";
  try {
    version = String(JSON.parse(readFileSync(pkgPath, "utf8")).version ?? "").trim();
  } catch (error) {
    throw new Error(`[cesium-version] cannot read ${pkgPath}: ${error.message}`);
  }
  if (!VERSION_RE.test(version)) {
    throw new Error(`[cesium-version] ${pkgPath} has an invalid version ${JSON.stringify(version)}`);
  }
  return version;
}
