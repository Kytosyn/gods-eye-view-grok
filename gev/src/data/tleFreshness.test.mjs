// @ts-nocheck
/**
 * Honest degraded-TLE labels: the satellites layer must say "bundled snapshot
 * from <UTC> (N h old)" instead of "just now" when the CelesTrak proxy serves
 * the bundled snapshot or a stale cache during an outage.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatTleAge,
  formatTleSnapshotTime,
  parseTleAgeSeconds,
  summarizeTleFreshness,
  tleResponseFreshness,
} from './tleFreshness.js';
import { layerFeedState } from './manager.js';
import { TLE_FALLBACK_SNAPSHOT } from './tleFallbackBundle.js';

test('parseTleAgeSeconds accepts non-negative numbers and rejects garbage', () => {
  assert.equal(parseTleAgeSeconds('9000'), 9000);
  assert.equal(parseTleAgeSeconds(42), 42);
  assert.equal(parseTleAgeSeconds('0'), 0);
  assert.equal(parseTleAgeSeconds('12.6'), 13);
  assert.equal(parseTleAgeSeconds(null), null);
  assert.equal(parseTleAgeSeconds(undefined), null);
  assert.equal(parseTleAgeSeconds(''), null);
  assert.equal(parseTleAgeSeconds('-5'), null);
  assert.equal(parseTleAgeSeconds('soon'), null);
});

test('formatTleAge renders s / min / h / d with a compact honest unit', () => {
  assert.equal(formatTleAge(42), '42 s');
  assert.equal(formatTleAge(60), '1 min');
  assert.equal(formatTleAge(12 * 60), '12 min');
  assert.equal(formatTleAge(3 * 3600), '3 h');
  assert.equal(formatTleAge(3 * 3600 + 20 * 60), '3 h 20 min');
  assert.equal(formatTleAge(2 * 86400 + 4 * 3600), '2 d 4 h');
  assert.equal(formatTleAge(2 * 86400), '2 d');
  assert.equal(formatTleAge(null), null);
});

test('formatTleSnapshotTime renders the snapshot fetched_at in UTC', () => {
  assert.equal(formatTleSnapshotTime('2026-12-31T23:49:13.190Z'), '2026-12-31 23:49 UTC');
  assert.equal(formatTleSnapshotTime(TLE_FALLBACK_SNAPSHOT.fetched_at), '2026-12-31 23:49 UTC');
  assert.equal(formatTleSnapshotTime('not-a-date'), null);
  assert.equal(formatTleSnapshotTime(null), null);
  assert.equal(formatTleSnapshotTime(''), null);
});

test('tleResponseFreshness classifies the proxy cache-status headers', () => {
  assert.deepEqual(
    tleResponseFreshness({ cacheStatus: 'HIT' }),
    { kind: 'live', snapshot: null, ageSeconds: null },
  );
  assert.deepEqual(
    tleResponseFreshness({ cacheStatus: 'MISS' }),
    { kind: 'live', snapshot: null, ageSeconds: null },
  );
  assert.deepEqual(
    tleResponseFreshness({
      cacheStatus: 'BUNDLED-FALLBACK',
      snapshot: '2026-12-31T23:49:13.190Z',
      ageSeconds: '9000',
    }),
    { kind: 'bundled', snapshot: '2026-12-31T23:49:13.190Z', ageSeconds: 9000 },
  );
  assert.deepEqual(
    tleResponseFreshness({ cacheStatus: 'STALE-ERROR', ageSeconds: 25200 }),
    { kind: 'stale', snapshot: null, ageSeconds: 25200 },
  );
  assert.deepEqual(
    tleResponseFreshness({ cacheStatus: 'NONE' }),
    { kind: 'none', snapshot: null, ageSeconds: null },
  );
  assert.deepEqual(tleResponseFreshness(), { kind: 'live', snapshot: null, ageSeconds: null });
});

test('summarizeTleFreshness is silent for live data and names age for degraded bodies', () => {
  const live = [
    { kind: 'live', snapshot: null, ageSeconds: null },
    { kind: 'live', snapshot: null, ageSeconds: null },
  ];
  assert.equal(summarizeTleFreshness(live), null);
  assert.equal(summarizeTleFreshness([]), null);

  const bundled = summarizeTleFreshness([
    { kind: 'bundled', snapshot: '2026-12-31T23:49:13.190Z', ageSeconds: 9000 },
    { kind: 'bundled', snapshot: '2026-12-31T23:49:13.190Z', ageSeconds: 9060 },
  ]);
  assert.equal(bundled.kind, 'bundled');
  assert.equal(bundled.ageSeconds, 9060, 'oldest group wins');
  assert.equal(bundled.text, 'bundled TLE snapshot from 2026-12-31 23:49 UTC (2 h 31 min old)');
  assert.match(bundled.text, /old\)$/);
  assert.doesNotMatch(bundled.text, /just now|live/i);

  // A thick group may already be a stale cache while thin ones fall back to the
  // snapshot: the snapshot label still wins because it is what most of the
  // catalog renders from.
  const mixed = summarizeTleFreshness([
    { kind: 'stale', snapshot: null, ageSeconds: 25200 },
    { kind: 'bundled', snapshot: '2026-12-31T23:49:13.190Z', ageSeconds: 9000 },
  ]);
  assert.equal(mixed.kind, 'bundled');

  const stale = summarizeTleFreshness([
    { kind: 'stale', snapshot: null, ageSeconds: 7 * 3600 },
    { kind: 'stale', snapshot: null, ageSeconds: 7 * 3600 + 60 },
  ]);
  assert.equal(stale.kind, 'stale');
  assert.equal(stale.text, 'cached TLEs (7 h 1 min old)');

  // No age header at all still yields an honest label, never a live claim.
  const noAge = summarizeTleFreshness([{ kind: 'bundled', snapshot: null, ageSeconds: null }]);
  assert.equal(noAge.text, 'bundled TLE snapshot');
  const noAgeStale = summarizeTleFreshness([{ kind: 'stale', snapshot: null, ageSeconds: null }]);
  assert.equal(noAgeStale.text, 'cached TLEs older than the 6 h TLE TTL');
});

test('the layer control state for degraded TLEs is FALLBACK / STALE, never nominal', () => {
  const now = new Date('2027-01-01T02:30:00Z');
  const bundledStats = {
    count: 804,
    lastUpdate: now,
    stale: false,
    status: 'fallback',
    error: 'bundled TLE snapshot from 2026-12-31 23:49 UTC (2 h 40 min old)',
  };
  assert.equal(layerFeedState(bundledStats), 'fallback');

  const staleStats = {
    count: 804,
    lastUpdate: now,
    stale: true,
    status: 'stale',
    error: 'cached TLEs (7 h old)',
  };
  assert.equal(layerFeedState(staleStats), 'stale');

  // The same honest label with a nominal status would have been swallowed.
  assert.equal(layerFeedState({ ...bundledStats, status: 'nominal' }), 'degraded');
});
