// Regression tests for the production /api/* bridge (Stage 3 — Deploy).
//
// The Nitro production middleware (server/middleware/gev-api.ts) turns the
// incoming Fetch Request into a Connect-style handler call through
// gev/connect-adapter.mjs. Two failures only appeared on the built serverless
// function, never in dev/Vite:
//   1. `new Request(url, { body: stream })` throws without `duplex: "half"`,
//      so every POST /api/* (Overpass, realtime debug log) returned 500.
//   2. Headers passed to `res.writeHead(status, headers)` are absent from
//      `res.getHeaders()` on a socket-less ServerResponse, so handlers that
//      answer that way lost Content-Type / Cache-Control / X-* headers.
//
// Simulate the deployed host (VERCEL=1) before importing the modules so the
// serverless branches are exercised and no repo-local files are touched.
process.env.VERCEL = "1";

import test from "node:test";
import assert from "node:assert/strict";

const { dispatchGevProxy } = await import("../connect-adapter.mjs");
const { default: gevApiMiddleware } = await import("../../server/middleware/gev-api.ts");

test("connect adapter preserves writeHead headers on the production path", async () => {
  // /api/firms keyless answers immediately (no network) via res.writeHead.
  const response = await dispatchGevProxy(new Request("http://internal/api/firms"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.error, "no_key");
  assert.equal(body.keyRequired, true);
});

test("connect adapter answers a POST with a 204 and no body", async () => {
  const response = await dispatchGevProxy(
    new Request("http://internal/api/realtime/debug-log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "adapter test" }),
    }),
  );
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
});

test("gev-api middleware bridges a streaming POST body (duplex)", async () => {
  const url = new URL("http://internal/api/realtime/debug-log");
  const incoming = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ note: "middleware test" }),
  });
  const event = {
    url,
    req: { method: "POST", headers: incoming.headers, body: incoming.body },
  };
  const response = await gevApiMiddleware(event, () => new Response("next"));
  assert.ok(response instanceof Response);
  assert.equal(response.status, 204);
});
