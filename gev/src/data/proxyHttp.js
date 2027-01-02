// @ts-nocheck
/**
 * Shared HTTP-proxy helpers for the God's Eye View dev/prod /api middlewares.
 *
 * Extracted from gev/vite.config.js so both the Vite proxies there and the
 * extracted geocode proxy (src/data/geocodeProxy.js) use the same limiter,
 * client key, response byte-cap and fetch helpers — one source of truth, and
 * the geocode proxy stays importable without loading the whole Vite config.
 *
 * @module proxyHttp
 */
import { isIP } from 'node:net';

/** Ordered list of Overpass API mirrors; tried sequentially on failure/rate-limit. */
export const OVERPASS_UPSTREAMS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  // Community full-planet instance (privateforge nonprofit) — added 2026-07-30
  // when all three mirrors above refused this IP (likely a dev-traffic rate
  // ban; refused connections fail in ms, so healthy mirrors above still win).
  // Verified: planet coverage (Texas query), CORS *, ~5-20 s cold latency.
  'https://overpass.private.coffee/api/interpreter',
];

const RATE_LIMITER_MAX_KEYS = 2000;

/**
 * Minimal fixed-window per-key rate limiter for the dev proxies. Not a hard
 * security boundary (dev-only), just a backstop so a runaway client can't hammer
 * the public Overpass / OSRM mirrors or exhaust this process.
 */
export function makeRateLimiter({ windowMs, max, globalMax }) {
  const hits = new Map(); // key -> number[] (timestamps within window)
  let globalTimes = []; // all hits in window, for the global backstop
  return function allow(key) {
    const now = Date.now();
    globalTimes = globalTimes.filter((t) => now - t < windowMs);
    if (globalMax && globalTimes.length >= globalMax) return false; // global backstop
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(now);
    hits.set(key, recent);
    globalTimes.push(now);
    // Hard key cap so a key-rotating caller can't grow the map without bound.
    if (hits.size > RATE_LIMITER_MAX_KEYS) {
      const oldest = hits.keys().next().value;
      if (oldest !== undefined) hits.delete(oldest);
    }
    if (hits.size > 256) {
      for (const [k, v] of hits) {
        if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
      }
    }
    return true;
  };
}

/**
 * Client key for rate limiting — deployment-aware.
 *
 * - On a deployed Vercel function (`VERCEL` set) the socket peer is the Vercel
 *   edge, identical for every viewer, so keying on it would collapse every
 *   viewer into one bucket and turn `max` (per client) into a site-wide cap.
 *   There we key on the client IP the platform sets at the edge.
 * - Everywhere else (Vite dev/preview, localhost, tests, a locally run
 *   function without the platform in front) the socket peer address IS the
 *   real client, so it stays the key.
 * - No trustworthy header on the deployed host → fall back to the socket key
 *   (never a constant or empty string shared across every viewer's identity).
 *
 * `env` is injectable so tests can flip the deployed/local branch explicitly.
 */
export function clientKey(req, env = process.env) {
  const forwarded = vercelClientIp(req, env);
  if (forwarded) return forwarded;
  return socketClientKey(req);
}

/**
 * Headers Vercel sets at the edge with the client IP, in preference order.
 *
 * `x-vercel-forwarded-for` is the Vercel-specific copy of the client IP (it
 * survives an upstream proxy rewriting `x-forwarded-for`); `x-real-ip` is the
 * single-address equivalent Vercel writes per request. Vercel OVERWRITES both
 * at its edge (docs: "we overwrite the X-Forwarded-For header and do not
 * forward external IPs … to prevent IP spoofing"), so a value a client sends
 * is discarded before the function runs and a spoofed header cannot mint fresh
 * quota. `x-forwarded-for` itself is never read: it is the generic
 * client-supplied header, and the left-most entry in particular is whatever
 * the caller put there.
 */
export const VERCEL_CLIENT_IP_HEADERS = Object.freeze(['x-vercel-forwarded-for', 'x-real-ip']);

/** True when running inside a deployed Vercel function. */
export function isVercelRuntime(env = process.env) {
  return Boolean(env && env.VERCEL);
}

/**
 * Plain socket peer address. Correct for localhost/dev where no proxy sits in
 * front; on Vercel it is the shared edge address (see {@link clientKey}).
 */
export function socketClientKey(req) {
  return String(req?.socket?.remoteAddress || 'local');
}

/** Read one header from a node `req.headers` object or a Fetch `Headers`. */
function readHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const value = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Canonicalise one address candidate to an IPv4/IPv6 key, or `''` when the
 * value is not an IP address (such a value is never used as a key).
 */
function canonicalAddress(raw) {
  let value = String(raw).trim().replace(/^"(.*)"$/, '$1').trim();
  // Bracketed IPv6, optionally with a port: [2001:db8::1]:443
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracketed) value = bracketed[1];
  // Bare IPv4 with a port: 203.0.113.7:443
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) value = value.slice(0, value.lastIndexOf(':'));
  // Drop an IPv6 zone index (fe80::1%eth0) — not part of the address.
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);
  const family = isIP(value);
  if (family === 4) return value;
  if (family === 6) {
    // Same viewer must not land under two keys: ::ffff:203.0.113.7 → 203.0.113.7.
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
    return mapped ? mapped[1] : value.toLowerCase();
  }
  return '';
}

/**
 * Parse a platform client-IP header value into a canonical address, or `''`.
 * The platform writes a single address; if a list is ever present the
 * right-most entry (the hop closest to the edge) wins, never the left-most
 * client-supplied one.
 */
export function normalizeClientIp(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const parts = raw.split(',');
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const address = canonicalAddress(parts[i]);
    if (address) return address;
  }
  return '';
}

/**
 * Client IP from Vercel's platform-set headers. Returns `''` off Vercel (the
 * headers are client-controlled there) or when no header carries an address.
 */
export function vercelClientIp(req, env = process.env) {
  if (!isVercelRuntime(env)) return '';
  const headers = req?.headers;
  for (const name of VERCEL_CLIENT_IP_HEADERS) {
    const address = normalizeClientIp(readHeader(headers, name));
    if (address) return address;
  }
  return '';
}

/**
 * Read a fetch() Response body as text with a hard byte cap. Rejects early on an
 * oversized Content-Length, then streams with a running cap so a chunked or
 * length-omitted response cannot blow past the limit. Throws { code:'RESPONSE_TOO_LARGE' }.
 */
export async function readResponseTextCapped(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    const err = new Error('Upstream response too large');
    err.code = 'RESPONSE_TOO_LARGE';
    throw err;
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) {
      const err = new Error('Upstream response too large');
      err.code = 'RESPONSE_TOO_LARGE';
      throw err;
    }
    return text;
  }
  const decoder = new TextDecoder();
  let out = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* no-op */ }
      const err = new Error('Upstream response too large');
      err.code = 'RESPONSE_TOO_LARGE';
      throw err;
    }
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

/** Parse a fetch() JSON response only after enforcing a hard byte cap. */
export async function readResponseJsonCapped(response, maxBytes) {
  return JSON.parse(await readResponseTextCapped(response, maxBytes));
}

/**
 * Return the existing promise for a cache key, or create one and remove it
 * only when that exact promise settles.
 */
export function coalesceProxyRequest(inFlight, key, create) {
  const existing = inFlight.get(key);
  if (existing) return { promise: existing, shared: true };
  let promise;
  promise = Promise.resolve()
    .then(create)
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });
  inFlight.set(key, promise);
  return { promise, shared: false };
}

export function requiredFiniteQueryNumber(params, key) {
  const value = params.get(key);
  if (value === null || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

/**
 * Edge/browser `Cache-Control` for cacheable public proxy 200s.
 *
 * `s-maxage` is what Vercel's edge CDN honours, so one upstream fetch is shared
 * across instances and viewers (a cold serverless instance no longer refetches
 * on every request); `stale-while-revalidate` lets a PoP answer from its cached
 * copy while it refreshes in the background. `max-age` is the browser lifetime.
 * Omit a field to leave it out (e.g. a browser-only cache).
 */
export function edgeCacheControl({ maxAge, sMaxAge, staleWhileRevalidate } = {}) {
  const parts = ['public'];
  if (Number.isFinite(maxAge)) parts.push(`max-age=${Math.round(maxAge)}`);
  if (Number.isFinite(sMaxAge)) parts.push(`s-maxage=${Math.round(sMaxAge)}`);
  if (Number.isFinite(staleWhileRevalidate)) {
    parts.push(`stale-while-revalidate=${Math.round(staleWhileRevalidate)}`);
  }
  return parts.join(', ');
}

const REGIONAL_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/**
 * Fetch a JSON document with a timeout and a hard response-size cap.
 * `fetchImpl` is injectable so tests can stub the upstream without a network.
 */
export async function fetchRegionalJson(url, {
  headers = {},
  timeoutMs = 9000,
  maxBytes = REGIONAL_MAX_RESPONSE_BYTES,
  fetchImpl = fetch,
} = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers });
    if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
    return readResponseJsonCapped(response, maxBytes);
  } finally {
    clearTimeout(timeout);
  }
}
