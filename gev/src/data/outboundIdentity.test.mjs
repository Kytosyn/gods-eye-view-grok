// @ts-nocheck
/**
 * Outbound request identity contract: every keyless proxy identifies itself
 * with the Kytosyn repo contact point, never the upstream author's repo URL
 * and never a bare un-tagged literal that omits a contact.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OUTBOUND_APPLICATION,
  OUTBOUND_REFERER,
  OUTBOUND_REPO_URL,
  OUTBOUND_USER_AGENT,
  userAgent,
} from './outboundIdentity.js';
import { GEOCODE_USER_AGENT } from './keylessGeocode.js';
import { DIGITRAFFIC_USER_AGENT } from './digitrafficAis.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GEV_DIR = path.resolve(HERE, '../..');
const REPO_ROOT = path.resolve(GEV_DIR, '..');
const KYTOSYN_REPO = 'https://github.com/Kytosyn/gods-eye-view-grok';
const UPSTREAM_OWNER = /bilawalsidhu/i;

/** Collect production source files (tests excluded: they assert the negative). */
function productionSources() {
  const files = [path.join(GEV_DIR, 'vite.config.js')];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (entry === 'node_modules' || entry === '.git' || entry === 'dist') continue;
        walk(full);
        continue;
      }
      if (!/\.(js|mjs|cjs|ts|tsx)$/.test(entry)) continue;
      if (/\.test\./.test(entry) || /\.spec\./.test(entry)) continue;
      files.push(full);
    }
  };
  walk(path.join(GEV_DIR, 'src'));
  walk(path.join(REPO_ROOT, 'server'));
  walk(path.join(REPO_ROOT, 'scripts'));
  return files;
}

test('exported User-Agent and Referer name the Kytosyn repo, never the upstream project', () => {
  assert.equal(OUTBOUND_REPO_URL, KYTOSYN_REPO);
  assert.equal(OUTBOUND_REFERER, KYTOSYN_REPO);
  assert.equal(OUTBOUND_USER_AGENT, `GodsEyeView/0.1 (+${KYTOSYN_REPO})`);
  for (const value of [OUTBOUND_APPLICATION, OUTBOUND_USER_AGENT, OUTBOUND_REFERER]) {
    assert.doesNotMatch(value, UPSTREAM_OWNER);
  }
  assert.match(OUTBOUND_USER_AGENT, /github\.com\/Kytosyn\/gods-eye-view-grok/);
  assert.match(OUTBOUND_REFERER, /github\.com\/Kytosyn\/gods-eye-view-grok/);
});

test('userAgent(tag) builds a descriptive per-proxy UA with the Kytosyn contact', () => {
  const ua = userAgent('celestrak-proxy');
  assert.equal(ua, `GodsEyeView/0.1 (celestrak-proxy; +${KYTOSYN_REPO})`);
  assert.match(ua, /github\.com\/Kytosyn\/gods-eye-view-grok/);
  assert.doesNotMatch(ua, UPSTREAM_OWNER);
  // No tag (or a blank tag) falls back to the plain application UA.
  assert.equal(userAgent(), OUTBOUND_USER_AGENT);
  assert.equal(userAgent('   '), OUTBOUND_USER_AGENT);
  assert.equal(userAgent(';;;'), OUTBOUND_USER_AGENT);
  // Header-breaking input is collapsed into a safe token.
  const sanitized = userAgent('weird tag; drop\r\nX-Evil: 1');
  assert.ok(!/[\r\n]/.test(sanitized));
  assert.match(sanitized, /^GodsEyeView\/0\.1 \(weird-tag-drop-X-Evil-1; \+https:\/\/github\.com\/Kytosyn\/gods-eye-view-grok\)$/);
  assert.ok(userAgent('x'.repeat(200)).length < 130, 'tag is length-capped');
});

test('geocode and Digitraffic constants are the one outbound User-Agent (no duplicate literals)', () => {
  assert.equal(GEOCODE_USER_AGENT, OUTBOUND_USER_AGENT);
  assert.equal(DIGITRAFFIC_USER_AGENT, OUTBOUND_USER_AGENT);
  // The Kytosyn UA literal appears in exactly one module: outboundIdentity.js.
  const sources = productionSources();
  const literalHits = sources.filter((file) => readFileSync(file, 'utf8').includes(KYTOSYN_REPO));
  assert.deepEqual(
    literalHits.map((file) => path.relative(REPO_ROOT, file)),
    ['gev/src/data/outboundIdentity.js', 'scripts/check-deploy-artifact.mjs'],
    'only outboundIdentity.js (and the deploy checker community URL) hard-code the Kytosyn repo URL',
  );
  // geocodeProxy consumes the shared constant rather than re-declaring a UA.
  const geocodeProxy = readFileSync(path.join(HERE, 'geocodeProxy.js'), 'utf8');
  assert.match(geocodeProxy, /GEOCODE_USER_AGENT/);
  assert.doesNotMatch(geocodeProxy, /User-Agent['"]\s*:\s*['"`]/);
});

test('production sources contain no upstream-repo URL (bilawalsidhu)', () => {
  const offenders = productionSources().filter((file) => UPSTREAM_OWNER.test(readFileSync(file, 'utf8')));
  assert.deepEqual(offenders.map((file) => path.relative(REPO_ROOT, file)), []);
});

test('gev/vite.config.js has no hard-coded upstream-repo URL and no raw User-Agent literals', () => {
  const source = readFileSync(path.join(GEV_DIR, 'vite.config.js'), 'utf8');
  assert.doesNotMatch(source, UPSTREAM_OWNER);
  assert.doesNotMatch(source, /github\.com/, 'vite.config.js gets the repo URL from outboundIdentity.js');

  const uaLines = source.split('\n').filter((line) => line.includes('User-Agent'));
  assert.ok(uaLines.length >= 10, `expected every outbound proxy UA line, found ${uaLines.length}`);
  for (const line of uaLines) {
    assert.ok(
      line.includes('userAgent(') || line.includes('OUTBOUND_USER_AGENT'),
      `User-Agent line does not route through outboundIdentity.js: ${line.trim()}`,
    );
    assert.doesNotMatch(line, /User-Agent['"]\s*:\s*['"`]/, `raw User-Agent literal: ${line.trim()}`);
  }

  const refererLines = source.split('\n').filter((line) => line.includes('Referer'));
  assert.equal(refererLines.length, 1, 'only the regional-brief Nominatim request sets Referer');
  assert.match(refererLines[0], /Referer:\s*OUTBOUND_REFERER/);
});
