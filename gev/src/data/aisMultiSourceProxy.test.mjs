// @ts-nocheck
// HTTP-level tests for the multi-source /api/ais-live handler: one failing
// source must never take the others down, rows merge and de-duplicate by MMSI
// with accurate source labels, and Pelyr stays opt-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';

const TEST_CACHE_DIR = path.join(os.tmpdir(), `gev-ais-multisource-${process.pid}-${Date.now()}`);
process.env.GEV_CACHE_DIR = TEST_CACHE_DIR;
delete process.env.AISSTREAM_API_KEY;
delete process.env.OPENWATERS_API_TOKEN;
delete process.env.PELYR_API_KEY;
delete process.env.PELYR_ENABLED;
delete process.env.OPENWATERS_BOUNDING_BOXES;
delete process.env.AISSTREAM_BOUNDING_BOXES;

const viteConfig = await import('../../vite.config.js');

const realFetch = globalThis.fetch;
/** @type {Array<{url: string, headers: Object}>} */
let upstreamCalls = [];
let pelyrPayload = null;

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  upstreamCalls.push({ url: u, headers: init.headers || {} });
  if (u.startsWith('https://meri.digitraffic.fi/api/ais/v1/locations')) {
    return new Response(JSON.stringify({
      features: [{
        mmsi: 230000001,
        geometry: { type: 'Point', coordinates: [24.9, 60.15] },
        properties: { timestampExternal: Date.now() - 5000, sog: 8.5, cog: 90, heading: 90 },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://meri.digitraffic.fi/api/ais/v1/vessels')) {
    return new Response(JSON.stringify([
      { mmsi: 230000001, name: 'TEST VESSEL', shipType: 80, imo: 9000001, destination: 'HELSINKI' },
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://api.pelyr.com/v1/vessels')) {
    return new Response(JSON.stringify(pelyrPayload), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error(`unexpected upstream fetch in aisMultiSourceProxy test: ${u}`);
};

function mountMatches(mount, url) {
  if (mount === '/') return true;
  return url === mount || url.startsWith(`${mount}/`) || url.startsWith(`${mount}?`);
}

async function startStack() {
  const stack = viteConfig.collectGevMiddlewares();
  const server = http.createServer((req, res) => {
    const entry = stack.find((e) => mountMatches(e.path, req.url));
    if (!entry) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    if (entry.path !== '/') {
      let rest = req.url.slice(entry.path.length);
      if (!rest || rest.startsWith('?')) rest = `/${rest}`;
      req.url = rest;
    }
    Promise.resolve(entry.handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(String(err));
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    request(urlPath, { localAddress = '127.0.0.1' } = {}) {
      return new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path: urlPath, method: 'GET', localAddress, agent: false, headers: { connection: 'close' } },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const body = Buffer.concat(chunks).toString('utf8');
              let json = null;
              try { json = JSON.parse(body); } catch { /* non-JSON */ }
              resolve({ status: res.statusCode, headers: res.headers, body, json });
            });
          },
        );
        req.on('error', reject);
        req.end();
      });
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function resetEnv() {
  delete process.env.VERCEL;
  delete process.env.OPENWATERS_API_TOKEN;
  delete process.env.PELYR_API_KEY;
  delete process.env.PELYR_ENABLED;
  delete process.env.OPENWATERS_URL;
  delete process.env.OPENWATERS_BOUNDING_BOXES;
  delete process.env.AISSTREAM_BOUNDING_BOXES;
  delete process.env.OPENWATERS_INITIAL_WAIT_MS;
  delete process.env.OPENWATERS_INITIAL_SETTLE_MS;
  delete process.env.OPENWATERS_SERVERLESS_CACHE_MS;
  delete process.env.OPENWATERS_SERVERLESS_RETRY_MS;
  delete process.env.OPENWATERS_SERVERLESS_RETRY_MIN_MS;
  delete process.env.OPENWATERS_SERVERLESS_RETRY_DELAY_MS;
  process.env.GEV_CACHE_DIR = TEST_CACHE_DIR;
  viteConfig._resetAisLiveStateForTest();
  upstreamCalls = [];
  pelyrPayload = null;
}

test('keyless mode serves Digitraffic alone (Baltic Sea coverage note)', async () => {
  resetEnv();
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50');
    assert.equal(res.status, 200);
    assert.equal(res.json.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
    assert.equal(res.json.coverage.keyless, true);
    assert.equal(res.json.rows.length, 1);
    assert.equal(res.json.sources, undefined);
    assert.doesNotMatch(res.body, /AISStream/);

    const track = await h.request('/api/ais-live/track?mmsi=230000001');
    assert.equal(track.status, 200);
    assert.deepEqual(track.json.samples, []);
    assert.equal(track.json.keyless, true);
  } finally {
    await h.close();
    resetEnv();
  }
});

test('Open Waters configured + Open Waters unreachable still serves Digitraffic with both source regions', async () => {
  resetEnv();
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  // An invalid URL makes the ws constructor throw synchronously in the
  // adapter (no network, no real stream): the Open Waters source fails while
  // Digitraffic keeps serving.
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.30&lon=103.90');
    assert.equal(res.status, 200);
    const payload = res.json;
    assert.equal(payload.status, 'live');
    assert.equal(payload.rows.length, 1);
    assert.equal(payload.rows[0].mmsi, '230000001');
    assert.equal(payload.rows[0].source, 'digitraffic');
    assert.equal(payload.rows[0].sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
    // The combined layer label only names sources that actually contribute —
    // an unreachable Open Waters source must not make the layer read as if it
    // were delivering. Its real status stays in sources[].
    assert.equal(payload.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
    assert.doesNotMatch(res.body, /AISStream/);

    const sources = new Map(payload.sources.map((entry) => [entry.id, entry]));
    assert.equal(sources.get('digitraffic').status, 'live');
    assert.equal(sources.get('digitraffic').coverage, 'Baltic Sea');
    const ow = sources.get('openwaters');
    assert.notEqual(ow.status, 'live');
    assert.match(ow.coverage, /^Viewer 1\.30°N 103\.90°E/);
    assert.ok(ow.region.south <= 1.30 && ow.region.north >= 1.30);
    assert.ok(ow.region.west <= 103.90 && ow.region.east >= 103.90);
    assert.ok((ow.region.north - ow.region.south) * (ow.region.east - ow.region.west) <= 400);
    assert.match(ow.attribution, /Open Waters AIS \(https:\/\/openwaters\.io\/ais\/\)/);
    assert.match(ow.attribution, /NLOD/);
    assert.match(ow.attribution, /CC BY 4\.0/);
    assert.match(payload.attribution, /Open Waters AIS/);
    // No credential leaks into the payload.
    assert.doesNotMatch(res.body, /unit-test-openwaters-token/);

    const track = await h.request('/api/ais-live/track?mmsi=230000001');
    assert.equal(track.status, 200);
    assert.match(track.json.source, /Open Waters AIS/);
    assert.deepEqual(track.json.samples, []);
  } finally {
    await h.close();
    resetEnv();
  }
});

test('Pelyr stays disabled without PELYR_ENABLED and is skipped without a key', async () => {
  resetEnv();
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50');
    assert.equal(res.status, 200);
    assert.equal(res.json.sources.some((entry) => entry.id === 'pelyr'), false);
    assert.equal(upstreamCalls.some((call) => call.url.includes('pelyr.com')), false);

    // Flag on but key missing → Pelyr entry reports disabled (missing key), no fetch.
    process.env.PELYR_ENABLED = '1';
    viteConfig._resetAisLiveStateForTest();
    const res2 = await h.request('/api/ais-live?maxRows=50');
    assert.equal(res2.status, 200);
    const pelyrEntry = res2.json.sources.find((entry) => entry.id === 'pelyr');
    assert.ok(pelyrEntry, 'pelyr entry reported when opted in');
    assert.equal(pelyrEntry.status, 'disabled');
    assert.match(pelyrEntry.error, /PELYR_API_KEY is not set/);
    assert.equal(upstreamCalls.some((call) => call.url.includes('pelyr.com')), false);
  } finally {
    await h.close();
    resetEnv();
  }
});

test('Pelyr enabled merges minimal rows, de-duplicates by MMSI and caches the snapshot', async () => {
  resetEnv();
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  process.env.PELYR_ENABLED = '1';
  process.env.PELYR_API_KEY = 'unit-test-pelyr-key';
  const nowIso = new Date().toISOString();
  pelyrPayload = {
    generated_at: nowIso,
    count: 2,
    truncated: false,
    vessels: [
      {
        mmsi: 525024097,
        position: { lat: 1.0774, lon: 103.8978, sog: 0.2, cog: 360, heading: 511, ts: nowIso, license: '1', plausibility: 'high', flags: [] },
        static: { name: 'CAPITOL T2001', type: 80, imo: 9612345, dest: 'SINGAPORE', license: '100' },
      },
      {
        // Same MMSI as the Digitraffic row; this fix is newer → Pelyr wins.
        mmsi: 230000001,
        position: { lat: 60.152, lon: 24.905, sog: 9.1, cog: 91, heading: 92, ts: nowIso, license: '100' },
      },
    ],
  };
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.30&lon=103.90');
    assert.equal(res.status, 200);
    const payload = res.json;
    assert.equal(payload.rows.length, 2, 'duplicate MMSI collapsed into one row');
    const byMmsi = new Map(payload.rows.map((row) => [row.mmsi, row]));
    assert.equal(byMmsi.get('230000001').source, 'pelyr');
    assert.equal(byMmsi.get('230000001').speed, 9.1);
    assert.equal(byMmsi.get('525024097').source, 'pelyr');
    assert.equal(byMmsi.get('525024097').name, 'CAPITOL T2001');
    assert.equal(byMmsi.get('525024097').type, '80');
    // Only minimal map-display fields reach the browser from Pelyr.
    const pelyrRow = byMmsi.get('525024097');
    for (const banned of ['license', 'plausibility', 'flags', 'callsign', 'draught', 'h3_r10']) {
      assert.equal(banned in pelyrRow, false, `raw Pelyr field ${banned} leaked`);
    }
    assert.doesNotMatch(JSON.stringify(payload.rows), /unit-test-pelyr-key/);

    const pelyrEntry = payload.sources.find((entry) => entry.id === 'pelyr');
    assert.equal(pelyrEntry.status, 'live');
    assert.match(pelyrEntry.attribution, /AIS data from Pelyr \(pelyr\.com\), Pelyr Data Licence 2\.0/);
    assert.match(pelyrEntry.coverage, /^Viewer 1\.30°N 103\.90°E/);
    assert.match(payload.sourceLabel, /Pelyr AIS/);

    const pelyrCalls = upstreamCalls.filter((call) => call.url.startsWith('https://api.pelyr.com/v1/vessels'));
    assert.equal(pelyrCalls.length, 1);
    const called = new URL(pelyrCalls[0].url);
    assert.equal(called.searchParams.get('max'), '1000');
    assert.ok(called.searchParams.get('bbox'));
    assert.equal(pelyrCalls[0].headers.Authorization, 'Bearer unit-test-pelyr-key');
    assert.match(pelyrCalls[0].headers['User-Agent'], /^GodsEyeView\/0\.1 \(ais-proxy;/);

    // Second immediate request is served from the 30 s cache: no new Pelyr call
    // (Free plan: 2 REST requests/minute) and the entry stays live from cache.
    const res2 = await h.request('/api/ais-live?maxRows=50&lat=1.30&lon=103.90');
    assert.equal(res2.status, 200);
    assert.equal(upstreamCalls.filter((call) => call.url.startsWith('https://api.pelyr.com/v1/vessels')).length, 1);
    const pelyrEntry2 = res2.json.sources.find((entry) => entry.id === 'pelyr');
    assert.equal(pelyrEntry2.status, 'live');
    assert.equal(res2.json.rows.length, 2);
  } finally {
    await h.close();
    resetEnv();
  }
});

/**
 * Local Open Waters stand-in: accepts one ws upgrade per stream, records the
 * upgrade headers and subscription frame, and answers a subscription with two
 * PositionReport envelopes centred on the requested bounding box.
 */
async function startMockOpenWaters() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  const { port } = wss.address();
  const connections = [];
  const subscriptions = [];
  let openCount = 0;
  wss.on('connection', (socket, req) => {
    openCount += 1;
    const record = { headers: req.headers || {}, open: true, socket };
    connections.push(record);
    socket.on('close', () => {
      if (record.open) {
        record.open = false;
        openCount -= 1;
      }
    });
    socket.on('error', () => {});
    socket.on('message', (data) => {
      let frame = null;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      subscriptions.push(frame);
      const box = frame?.BoundingBoxes?.[0];
      const lat = box ? (box[0][0] + box[1][0]) / 2 : 1.29;
      const lon = box ? (box[0][1] + box[1][1]) / 2 : 103.85;
      const timeUtc = new Date().toISOString();
      for (const [mmsi, offset] of [[525024097, 0.01], [525024098, -0.01]]) {
        socket.send(JSON.stringify({
          MessageType: 'PositionReport',
          MetaData: {
            MMSI: mmsi,
            ShipName: `MOCK ${mmsi}`,
            latitude: lat + offset,
            longitude: lon,
            time_utc: timeUtc,
          },
          Message: { PositionReport: { Sog: 10.5, Cog: 95, TrueHeading: 95 } },
        }));
      }
    });
  });
  return {
    port,
    url: `ws://127.0.0.1:${port}`,
    connections,
    subscriptions,
    get openCount() {
      return openCount;
    },
    async close() {
      for (const record of connections) {
        try {
          record.socket.terminate();
        } catch { /* already gone */ }
      }
      await new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

test('serverless (Vercel) Open Waters path: ws stream, bounded wait, cache and slot release', async () => {
  resetEnv();
  const ow = await startMockOpenWaters();
  process.env.VERCEL = '1';
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = ow.url;
  process.env.OPENWATERS_INITIAL_SETTLE_MS = '150';
  process.env.OPENWATERS_INITIAL_WAIT_MS = '3000';
  process.env.OPENWATERS_SERVERLESS_CACHE_MS = '60000';
  const h = await startStack();
  try {
    const startedAt = Date.now();
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    const elapsed = Date.now() - startedAt;
    assert.equal(res.status, 200);
    const payload = res.json;

    const owEntry = payload.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(owEntry.status, 'live');
    assert.equal(owEntry.rowCount, 2);
    assert.match(owEntry.coverage, /^Viewer 1\.29°N 103\.85°E/);
    assert.ok(owEntry.region.south <= 1.29 && owEntry.region.north >= 1.29);
    assert.ok(owEntry.region.west <= 103.85 && owEntry.region.east >= 103.85);
    assert.ok((owEntry.region.north - owEntry.region.south) * (owEntry.region.east - owEntry.region.west) <= 400);

    const owRows = payload.rows.filter((row) => row.source === 'openwaters');
    assert.equal(owRows.length, 2);
    assert.ok(owRows.some((row) => row.mmsi === '525024097' && row.name === 'MOCK 525024097'));
    assert.match(payload.sourceLabel, /Open Waters AIS/);
    assert.match(payload.sourceLabel, /Digitraffic Open AIS/);
    assert.doesNotMatch(res.body, /unit-test-openwaters-token/);

    // One stream, one subscription frame carrying the token, the clamped viewer
    // box (free-plan limits) and the default message types.
    assert.equal(ow.connections.length, 1);
    assert.equal(ow.subscriptions.length, 1);
    const sub = ow.subscriptions[0];
    assert.equal(sub.APIKey, 'unit-test-openwaters-token');
    assert.deepEqual(sub.BoundingBoxes, [[
      [owEntry.region.south, owEntry.region.west],
      [owEntry.region.north, owEntry.region.east],
    ]]);
    assert.ok(sub.FilterMessageTypes.includes('PositionReport'));
    // Identifying User-Agent on the upgrade (Open Waters free-plan request).
    assert.match(String(ow.connections[0].headers['user-agent']), /^GodsEyeView\/0\.1 \(ais-proxy; \+https:\/\/github\.com\/Kytosyn\/gods-eye-view-grok\)$/);

    // Bounded wait: the request answered shortly after the first messages
    // instead of waiting out the full deadline.
    assert.ok(elapsed >= 150 && elapsed < 2500, `expected a bounded wait, request took ${elapsed}ms`);

    // The stream slot is released after the collection (free plan: 2 streams).
    for (let i = 0; i < 20 && ow.openCount > 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(ow.openCount, 0, 'serverless collection must terminate its stream');

    // Immediate second request for the same region is served from the cache:
    // no second stream, no second subscription.
    const res2 = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    assert.equal(res2.status, 200);
    assert.equal(ow.connections.length, 1, 'cached response must not open another stream');
    assert.equal(ow.subscriptions.length, 1);
    const owEntry2 = res2.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(owEntry2.status, 'live');
    assert.equal(res2.json.rows.filter((row) => row.source === 'openwaters').length, 2);

    // A viewer outside the cached box re-collects on one new stream whose
    // subscription follows the new region.
    const res3 = await h.request('/api/ais-live?maxRows=50&lat=52.50&lon=13.40');
    assert.equal(res3.status, 200);
    assert.equal(ow.connections.length, 2);
    const sub2 = ow.subscriptions[1];
    assert.ok(sub2.BoundingBoxes[0][0][0] <= 52.5 && sub2.BoundingBoxes[0][1][0] >= 52.5);
    assert.ok(sub2.BoundingBoxes[0][0][1] <= 13.4 && sub2.BoundingBoxes[0][1][1] >= 13.4);
    const owEntry3 = res3.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(owEntry3.status, 'live');
    assert.equal(owEntry3.rowCount, 2);
    assert.match(owEntry3.coverage, /^Viewer 52\.50°N 13\.40°E/);
  } finally {
    await h.close();
    await ow.close();
    resetEnv();
  }
});

test('serverless (Vercel) Open Waters failure cools down instead of re-streaming per request', async () => {
  resetEnv();
  process.env.VERCEL = '1';
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  // An invalid URL makes the ws constructor throw synchronously — a transport
  // failure with no network.
  process.env.OPENWATERS_URL = 'not-a-ws-url';
  process.env.OPENWATERS_INITIAL_WAIT_MS = '2000';
  process.env.OPENWATERS_SERVERLESS_RETRY_MS = '60000';
  const h = await startStack();
  try {
    const firstStart = Date.now();
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    const firstMs = Date.now() - firstStart;
    assert.equal(res.status, 200);
    const ow = res.json.sources.find((entry) => entry.id === 'openwaters');
    assert.notEqual(ow.status, 'live');
    assert.equal(ow.rowCount, 0);
    // A failed connection attempt ends the wait immediately — no 2 s stall.
    assert.ok(firstMs < 1500, `transport failure waited ${firstMs}ms`);
    // Honest combined label: only the contributing source is named.
    assert.equal(res.json.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');
    assert.doesNotMatch(res.json.sourceLabel, /Open Waters AIS/);

    const secondStart = Date.now();
    const res2 = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    const secondMs = Date.now() - secondStart;
    assert.equal(res2.status, 200);
    assert.ok(secondMs < 500, `cooldown reply took ${secondMs}ms`);
    const ow2 = res2.json.sources.find((entry) => entry.id === 'openwaters');
    assert.notEqual(ow2.status, 'live');
    assert.equal(ow2.rowCount, 0);
    assert.match(ow2.error, /Invalid URL|unavailable/i);
  } finally {
    await h.close();
    resetEnv();
  }
});

/** Scripted Open Waters stand-in: per-connection plan decides close vs send. */
async function startScriptedOpenWaters(plan) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  const { port } = wss.address();
  const connections = [];
  let openCount = 0;
  let peakOpen = 0;
  let index = 0;
  wss.on('connection', (socket, req) => {
    const connectionIndex = index;
    index += 1;
    const record = { index: connectionIndex, headers: req.headers || {}, socket, open: true, subscriptions: 0 };
    connections.push(record);
    openCount += 1;
    peakOpen = Math.max(peakOpen, openCount);
    socket.on('close', () => {
      if (record.open) {
        record.open = false;
        openCount -= 1;
      }
    });
    socket.on('error', () => {});
    socket.on('message', (data) => {
      record.subscriptions += 1;
      let frame = null;
      try { frame = JSON.parse(String(data)); } catch { return; }
      const step = (typeof plan === 'function' ? plan(connectionIndex, frame) : plan[connectionIndex]) || {};
      if (step.close) {
        socket.close(step.close.code ?? 1011, step.close.reason ?? 'server closed');
        return;
      }
      if (step.silent) return;
      const box = frame?.BoundingBoxes?.[0];
      const lat = box ? (box[0][0] + box[1][0]) / 2 : 1.29;
      const lon = box ? (box[0][1] + box[1][1]) / 2 : 103.85;
      const send = () => {
        if (socket.readyState !== 1) return;
        const timeUtc = new Date().toISOString();
        for (const [mmsi, offset] of [[525024097, 0.01], [525024098, -0.01]]) {
          socket.send(JSON.stringify({
            MessageType: 'PositionReport',
            MetaData: {
              MMSI: mmsi,
              ShipName: `MOCK ${mmsi}`,
              latitude: lat + offset,
              longitude: lon,
              time_utc: timeUtc,
            },
            Message: { PositionReport: { Sog: 10.5, Cog: 95, TrueHeading: 95 } },
          }));
        }
      };
      if (step.delayMs > 0) setTimeout(send, step.delayMs);
      else send();
    });
  });
  return {
    port,
    url: `ws://127.0.0.1:${port}`,
    connections,
    get openCount() { return openCount; },
    get peakOpen() { return peakOpen; },
    async close() {
      for (const record of connections) {
        try {
          record.socket.terminate();
        } catch { /* already gone */ }
      }
      await new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

test('serverless retries once when the stream closes before delivering vessels', async () => {
  resetEnv();
  // First connection is dropped right after the subscription (the prod-mode
  // miss: instant close, no rows); the second serves vessels.
  const ow = await startScriptedOpenWaters([
    { close: { code: 1011, reason: 'upstream dropped the stream' } },
    {},
  ]);
  process.env.VERCEL = '1';
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = ow.url;
  process.env.OPENWATERS_INITIAL_SETTLE_MS = '150';
  process.env.OPENWATERS_INITIAL_WAIT_MS = '4000';
  process.env.OPENWATERS_SERVERLESS_CACHE_MS = '60000';
  const h = await startStack();
  try {
    const startedAt = Date.now();
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    const elapsed = Date.now() - startedAt;
    assert.equal(res.status, 200);
    const owEntry = res.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(owEntry.status, 'live');
    assert.equal(owEntry.rowCount, 2);
    assert.equal(owEntry.error, null);
    assert.equal(owEntry.collection.attempts, 2, 'one empty wait must trigger exactly one retry');
    assert.equal(owEntry.collection.servedFrom, 'stream');
    assert.equal(owEntry.collection.rows, 2);
    assert.ok(['settle', 'target'].includes(owEntry.collection.endedBy), `endedBy ${owEntry.collection.endedBy}`);
    assert.ok(elapsed < 3500, `single retry should stay inside the budget, took ${elapsed}ms`);
    assert.equal(ow.connections.length, 2, 'retry opens one new stream');
    assert.ok(ow.connections[1].subscriptions >= 1, 'retry re-subscribes with the same region');
    // Free plan allows 2 streams per account: never hold two at once.
    assert.ok(ow.peakOpen <= 1, `concurrent streams peaked at ${ow.peakOpen}`);
    for (let i = 0; i < 20 && ow.openCount > 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(ow.openCount, 0, 'collection must still release the stream slot');
    assert.doesNotMatch(res.body, /unit-test-openwaters-token/);
  } finally {
    await h.close();
    await ow.close();
    resetEnv();
  }
});

test('serverless retries at most once, reports the close reason, then cools down', async () => {
  resetEnv();
  const ow = await startScriptedOpenWaters([
    { close: { code: 1008, reason: 'stream limit exceeded' } },
    { close: { code: 1008, reason: 'stream limit exceeded' } },
    { close: { code: 1008, reason: 'stream limit exceeded' } },
  ]);
  process.env.VERCEL = '1';
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = ow.url;
  process.env.OPENWATERS_INITIAL_WAIT_MS = '4000';
  process.env.OPENWATERS_SERVERLESS_RETRY_MS = '60000';
  const h = await startStack();
  try {
    const startedAt = Date.now();
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    const firstMs = Date.now() - startedAt;
    assert.equal(res.status, 200);
    const owEntry = res.json.sources.find((entry) => entry.id === 'openwaters');
    assert.notEqual(owEntry.status, 'live');
    assert.equal(owEntry.rowCount, 0);
    assert.match(owEntry.error, /websocket closed/i);
    assert.match(owEntry.error, /code 1008/);
    assert.match(owEntry.error, /stream limit exceeded/);
    assert.equal(owEntry.collection.attempts, 2, 'retry is bounded to one');
    assert.equal(owEntry.collection.servedFrom, 'none');
    assert.equal(ow.connections.length, 2);
    assert.ok(ow.peakOpen <= 1, `concurrent streams peaked at ${ow.peakOpen}`);
    assert.ok(firstMs < 3000, `two instant closes + retry delay should answer quickly, took ${firstMs}ms`);
    assert.equal(res.json.sourceLabel, 'Digitraffic Open AIS (Baltic Sea)');

    // Cooldown: the next request inside the 60 s window opens no stream.
    const secondStart = Date.now();
    const res2 = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    assert.equal(res2.status, 200);
    assert.ok(Date.now() - secondStart < 500, 'cooldown reply must be immediate');
    assert.equal(ow.connections.length, 2, 'cooldown must not open another stream');
    const ow2 = res2.json.sources.find((entry) => entry.id === 'openwaters');
    assert.notEqual(ow2.status, 'live');
    assert.equal(ow2.rowCount, 0);
    assert.equal(ow2.collection.coolingDown, true);
  } finally {
    await h.close();
    await ow.close();
    resetEnv();
  }
});

test('serverless serves the warm snapshot stale with its true age when a fresh collection fails', async () => {
  resetEnv();
  const ow = await startScriptedOpenWaters([
    {}, // collection 1 succeeds
    { close: { code: 1011, reason: 'upstream dropped the stream' } },
    { close: { code: 1011, reason: 'upstream dropped the stream' } },
    { close: { code: 1011, reason: 'upstream dropped the stream' } },
  ]);
  process.env.VERCEL = '1';
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = ow.url;
  process.env.OPENWATERS_INITIAL_SETTLE_MS = '150';
  process.env.OPENWATERS_INITIAL_WAIT_MS = '3000';
  process.env.OPENWATERS_SERVERLESS_CACHE_MS = '100';
  process.env.OPENWATERS_SERVERLESS_RETRY_MS = '60000';
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    assert.equal(res.status, 200);
    const live = res.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(live.status, 'live');
    assert.equal(live.rowCount, 2);
    assert.equal(ow.connections.length, 1);

    // Let the 100 ms snapshot cache expire, then force a re-collection that fails.
    await new Promise((resolve) => setTimeout(resolve, 220));
    const res2 = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    assert.equal(res2.status, 200);
    const stale = res2.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(stale.status, 'stale', 'failed refresh keeps the warm snapshot honestly labelled stale');
    assert.equal(stale.rowCount, 2);
    assert.match(stale.error, /Open Waters collection failed/);
    assert.match(stale.error, /serving Open Waters snapshot from \d+(ms|s) ago/);
    assert.ok(stale.silentForMs >= 150, `snapshot age must be reported, got ${stale.silentForMs}`);
    assert.equal(stale.collection.servedFrom, 'stale-cache');
    assert.equal(stale.collection.attempts, 2, 'the failed refresh retried once');
    assert.equal(stale.collection.snapshotRows, 2);
    assert.ok(stale.collection.snapshotAgeMs >= 150);
    // The stale rows still reach the browser and keep their source label.
    const owRows = res2.json.rows.filter((row) => row.source === 'openwaters');
    assert.equal(owRows.length, 2);
    assert.match(res2.json.sourceLabel, /Open Waters AIS/);
    assert.equal(ow.connections.length, 3, 'one successful + one failed collection with one retry');

    // Third request inside the cooldown reuses the stale snapshot, no new stream.
    const res3 = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    const stale3 = res3.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(stale3.status, 'stale');
    assert.equal(stale3.rowCount, 2);
    assert.equal(ow.connections.length, 3, 'cooldown must not open another stream');
  } finally {
    await h.close();
    await ow.close();
    resetEnv();
  }
});

test('serverless default wait tolerates a first message slower than the old 4 s cap', async () => {
  resetEnv();
  const ow = await startScriptedOpenWaters([{ delayMs: 4200 }]);
  process.env.VERCEL = '1';
  process.env.OPENWATERS_API_TOKEN = 'unit-test-openwaters-token';
  process.env.OPENWATERS_URL = ow.url;
  process.env.OPENWATERS_INITIAL_SETTLE_MS = '150';
  // OPENWATERS_INITIAL_WAIT_MS deliberately unset: exercises the shipped 7 s default.
  const h = await startStack();
  try {
    const res = await h.request('/api/ais-live?maxRows=50&lat=1.29&lon=103.85');
    assert.equal(res.status, 200);
    const owEntry = res.json.sources.find((entry) => entry.id === 'openwaters');
    assert.equal(owEntry.status, 'live');
    assert.equal(owEntry.rowCount, 2);
    assert.ok(owEntry.collection.firstRowMs >= 4000, `first row at ${owEntry.collection.firstRowMs}ms`);
    assert.equal(owEntry.collection.attempts, 1);
    assert.equal(owEntry.collection.servedFrom, 'stream');
    assert.equal(ow.connections.length, 1, 'a slow but successful stream must not be retried');
  } finally {
    await h.close();
    await ow.close();
    resetEnv();
  }
});

test.after(() => {
  globalThis.fetch = realFetch;
});
