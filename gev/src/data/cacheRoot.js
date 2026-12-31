// Cache-root resolution for the GEV proxy disk caches (Stage 3 — Deploy).
//
// Local dev keeps the repo-local `.gev-cache/` directory (gitignored, survives
// dev-server restarts). Serverless hosts mount the deployment read-only —
// Vercel sets VERCEL=1, AWS Lambda sets AWS_LAMBDA_FUNCTION_NAME — so every
// disk write under process.cwd() would fail with EROFS on the deployed
// function. Those hosts get os.tmpdir()/gev-cache instead: writable, and
// shared across warm invocations of the same instance. GEV_CACHE_DIR
// overrides both.
import os from 'node:os';
import path from 'node:path';

/** Whether the env looks like a read-only serverless host (Vercel / Lambda). */
export function isServerlessEnv(env = process.env) {
  return Boolean(env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME);
}

/**
 * Writable root for GEV disk caches.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @param {string} [tmpdir]
 * @returns {string}
 */
export function gevCacheDir(env = process.env, cwd = process.cwd(), tmpdir = os.tmpdir()) {
  const override = String(env.GEV_CACHE_DIR ?? '').trim();
  if (override) return override;
  if (isServerlessEnv(env)) return path.join(tmpdir, 'gev-cache');
  return path.join(cwd, '.gev-cache');
}
