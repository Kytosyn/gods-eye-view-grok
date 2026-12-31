// Unit tests for the proxy cache-root resolution (Stage 3 — Deploy).
// Pure functions only — no disk I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { gevCacheDir, isServerlessEnv } from './cacheRoot.js';

test('local dev keeps the repo-local .gev-cache directory', () => {
  assert.equal(isServerlessEnv({}), false);
  assert.equal(gevCacheDir({}, '/repo/app', '/tmp/x'), path.join('/repo/app', '.gev-cache'));
});

test('Vercel and Lambda redirects the cache root to os.tmpdir()', () => {
  for (const env of [
    { VERCEL: '1' },
    { VERCEL: '1', VERCEL_ENV: 'production' },
    { AWS_LAMBDA_FUNCTION_NAME: 'gods-eye-view' },
  ]) {
    assert.equal(isServerlessEnv(env), true);
    assert.equal(gevCacheDir(env, '/repo/app', '/tmp/x'), path.join('/tmp/x', 'gev-cache'));
  }
});

test('GEV_CACHE_DIR overrides both paths', () => {
  assert.equal(gevCacheDir({ GEV_CACHE_DIR: '/data/cache' }, '/repo', '/tmp/x'), '/data/cache');
  assert.equal(gevCacheDir({ GEV_CACHE_DIR: ' /data/cache ', VERCEL: '1' }, '/repo', '/tmp/x'), '/data/cache');
  // Blank override falls through to the host default.
  assert.equal(gevCacheDir({ GEV_CACHE_DIR: '   ', VERCEL: '1' }, '/repo', '/tmp/x'), path.join('/tmp/x', 'gev-cache'));
});

test('default tmpdir is os.tmpdir() on serverless', () => {
  assert.equal(gevCacheDir({ VERCEL: '1' }, '/repo'), path.join(os.tmpdir(), 'gev-cache'));
});
