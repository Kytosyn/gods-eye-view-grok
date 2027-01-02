/**
 * Baseline security response headers for the public deployment (CoS review
 * cycle 4, card t_2f72b3c2).
 *
 * Named `00-…` on purpose: Nitro registers `server/middleware/*` files in
 * lexicographic filename order, and this middleware must wrap the entire
 * downstream chain. `pwa-chrome.ts` short-circuits `/manifest.webmanifest`
 * without calling `next()`, and the `/api/*` broker answers some requests
 * itself, so a middleware that ran later would miss those responses.
 *
 * Deliberately no Content-Security-Policy here: Cesium, Google Fonts and the
 * external tile / imagery origins need an explicit allow-list before a
 * `script-src` policy can be shipped. The frame guard uses X-Frame-Options.
 *
 * `vercel.json` repeats the exact same header set for responses served
 * straight from the filesystem handle (static assets never reach Nitro);
 * `scripts/check-deploy-artifact.mjs` asserts both sources agree.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": "camera=(), microphone=(), geolocation=(self)",
};

interface SecurityEvent {
  url: URL;
}

function applySecurityHeaders(response: Response): Response {
  const merged = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) merged.set(name, value);
  try {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
    return response;
  } catch {
    // Guarded (immutable) headers — rebuild the response around the same body.
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: merged,
    });
  }
}

export default async function securityHeadersMiddleware(
  _event: SecurityEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const result = await next();
  if (result instanceof Response) return applySecurityHeaders(result);
  return result;
}
