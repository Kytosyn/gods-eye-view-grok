/**
 * Production /api/* broker for God's Eye View data layers.
 * Dev uses the same handlers via Vite configureServer in gev/vite.config.js.
 */
interface GrokEvent {
  url: URL;
  req: {
    method: string;
    headers: Headers;
    body?: ReadableStream<Uint8Array> | null;
  };
}

export default async function gevApiMiddleware(
  event: GrokEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const path = event.url.pathname;
  if (!path.startsWith("/api/")) return next();

  const { dispatchGevProxy } = await import("../../gev/connect-adapter.mjs");

  const method = (event.req.method ?? "GET").toUpperCase();
  const headers = event.req.headers ?? new Headers();
  const body =
    method === "GET" || method === "HEAD" ? undefined : (event.req.body ?? undefined);

  // Node's fetch (undici) requires `duplex: "half"` whenever a Request is
  // built with a streaming body; without it every POST /api/* throws
  // "RequestInit: duplex option is required when sending a body".
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (body !== undefined) {
    init.body = body;
    init.duplex = "half";
  }
  const request = new Request(event.url, init);

  try {
    const response = await dispatchGevProxy(request);
    if (response) return response;
  } catch (error) {
    console.error("[gev-api] proxy failed:", error);
    return new Response(JSON.stringify({ error: "Upstream proxy failed" }), {
      status: 502,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  return next();
}
