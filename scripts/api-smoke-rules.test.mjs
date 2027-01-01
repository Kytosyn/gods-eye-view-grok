/**
 * api-smoke classification rules (scripts/api-smoke-rules.mjs): a live
 * OpenSky/adsb.lol 200 is PASS, an explicitly labelled 503 upstream outage is
 * the separate DEGRADED state, and opaque errors (the old 502
 * `{"error":"OpenSky proxy error"}`) stay FAIL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOpenSkyAircraft, summarizeSmokeResults } from './api-smoke-rules.mjs';

const DEGRADED_BODY = {
  error: 'Aircraft upstream unavailable: OpenSky Network did not answer within 4.5 s and the adsb.lol regional fallback is unavailable',
  degraded: true,
  reason: 'upstream_timeout',
  sources: ['OpenSky Network', 'adsb.lol regional fallback'],
  retryAfterSeconds: 60,
};

const DEGRADED_HEADERS = {
  'content-type': 'application/json',
  'retry-after': '60',
  'x-flight-degraded': 'upstream-unavailable',
  'x-opensky-auth-reason': 'upstream_timeout',
};

test('200 states array is PASS live (OpenSky or labelled adsb.lol regional)', () => {
  const openSky = classifyOpenSkyAircraft({
    status: 200,
    headers: {},
    json: { time: 1, states: [[], []] },
  });
  assert.equal(openSky.ok, true);
  assert.equal(openSky.state, 'live');
  assert.match(openSky.detail, /states 2, source OpenSky Network/);
  assert.equal(openSky.measured.states, 2);

  const regional = classifyOpenSkyAircraft({
    status: 200,
    headers: { 'x-flight-source': 'adsb.lol', 'x-flight-coverage': '250nm regional fallback' },
    json: { time: 1, states: [[]] },
  });
  assert.equal(regional.ok, true);
  assert.equal(regional.state, 'live');
  assert.match(regional.detail, /states 1, source adsb\.lol \(250nm regional fallback\)/);
  assert.equal(regional.measured.source, 'adsb.lol');
});

test('explicitly labelled 503 degraded payload is the separate upstream-unavailable state', () => {
  const out = classifyOpenSkyAircraft({ status: 503, headers: DEGRADED_HEADERS, json: DEGRADED_BODY });
  assert.equal(out.ok, false);
  assert.equal(out.state, 'upstream-unavailable');
  assert.match(out.detail, /status 503, labelled upstream outage \(upstream_timeout\), retry 60s/);
  assert.equal(out.measured.reason, 'upstream_timeout');
  assert.equal(out.measured.retryAfter, 60);
});

test('opaque 502 error stays a FAIL, and an unlabelled 503 is not DEGRADED', () => {
  const opaque = classifyOpenSkyAircraft({
    status: 502,
    headers: { 'content-type': 'application/json' },
    json: { error: 'OpenSky proxy error' },
  });
  assert.equal(opaque.ok, false);
  assert.equal(opaque.state, 'error');
  assert.match(opaque.detail, /status 502, states null, error "OpenSky proxy error"/);

  const missingLabel = classifyOpenSkyAircraft({
    status: 503,
    headers: DEGRADED_HEADERS,
    json: { ...DEGRADED_BODY, degraded: false },
  });
  assert.equal(missingLabel.state, 'error');

  const missingRetryAfter = classifyOpenSkyAircraft({
    status: 503,
    headers: { ...DEGRADED_HEADERS, 'retry-after': '' },
    json: DEGRADED_BODY,
  });
  assert.equal(missingRetryAfter.state, 'error');

  const missingHeader = classifyOpenSkyAircraft({
    status: 503,
    headers: { 'retry-after': '60' },
    json: DEGRADED_BODY,
  });
  assert.equal(missingHeader.state, 'error');

  const okWithoutStates = classifyOpenSkyAircraft({ status: 200, headers: {}, json: { time: 1 } });
  assert.equal(okWithoutStates.ok, false);
  assert.equal(okWithoutStates.state, 'error');
});

test('summarizeSmokeResults counts degraded separately from passes and failures', () => {
  const summary = summarizeSmokeResults([
    { ok: true, state: 'live' },
    { ok: true, state: 'live' },
    { ok: false, state: 'upstream-unavailable' },
    { ok: false, state: 'error' },
  ]);
  assert.deepEqual(summary, { passed: 2, degraded: 1, failed: 1, total: 4 });
  assert.deepEqual(summarizeSmokeResults([{ ok: true }, { ok: false }]), {
    passed: 1,
    degraded: 0,
    failed: 1,
    total: 2,
  });
});
