// @ts-nocheck
// Watchdog / adapter close-detail contract: a websocket close must name the
// upstream close code and reason so a serverless collection miss is
// diagnosable instead of a bare "websocket closed".
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAisWatchdog } from './aisWatchdog.js';
import { closeReasonText } from './aisStreamAdapter.js';

function fixedClock() {
  const state = { now: 0 };
  return {
    state,
    clock: { wall: () => state.now, mono: () => state.now },
  };
}

test('onClose keeps the generic error without detail and names code/reason when given', () => {
  const { clock, state } = fixedClock();
  const plain = createAisWatchdog({ clock, backoffMs: [5000, 15000] });
  plain.configure({ hasKey: true, hasTransport: true });
  const [first] = plain.tick();
  assert.equal(first.type, 'connect');
  assert.deepEqual(plain.onClose(first.generation), []);
  assert.equal(plain.snapshot().status, 'reconnecting');
  assert.equal(plain.snapshot().error, 'AISStream websocket closed');

  const detailed = createAisWatchdog({ clock, backoffMs: [5000, 15000] });
  detailed.configure({ hasKey: true, hasTransport: true });
  const [second] = detailed.tick();
  assert.equal(second.type, 'connect');
  detailed.onClose(second.generation, {
    code: 1008,
    reason: 'stream limit exceeded',
    message: 'AISStream websocket closed (code 1008 stream limit exceeded)',
  });
  assert.equal(detailed.snapshot().status, 'reconnecting');
  assert.equal(detailed.snapshot().error, 'AISStream websocket closed (code 1008 stream limit exceeded)');
  // The first transport backoff rung still applies (no policy change).
  assert.equal(detailed.snapshot().nextAttemptAt, state.now + 5000);
  assert.equal(detailed.debugState().reconnectAttempt, 1);
});

test('a close event from a socket the watchdog no longer owns changes nothing', () => {
  const { clock } = fixedClock();
  const wd = createAisWatchdog({ clock, backoffMs: [5000] });
  wd.configure({ hasKey: true, hasTransport: true });
  const [first] = wd.tick();
  wd.dispose();
  assert.deepEqual(wd.onClose(first.generation, { message: 'AISStream websocket closed (code 1006)' }), []);
  assert.equal(wd.snapshot().status, 'idle');
  assert.equal(wd.snapshot().error, null);
});

test('closeReasonText decodes ws Buffer reasons, strings and absent values', () => {
  assert.equal(closeReasonText(Buffer.from('stream limit exceeded')), 'stream limit exceeded');
  assert.equal(closeReasonText(new TextEncoder().encode(' policy ')), 'policy');
  assert.equal(closeReasonText('  dropped  '), 'dropped');
  assert.equal(closeReasonText(undefined), '');
  assert.equal(closeReasonText(null), '');
});
