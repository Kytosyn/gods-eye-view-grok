/**
 * Single source of truth for document head chrome — the web-app manifest link,
 * apple-touch-icon, theme colour and the share/OG metas — shared by the Vite
 * plugin (`scripts/pwa-chrome-plugin.mjs`) and the Nitro middleware
 * (`server/middleware/pwa-chrome.ts`). Plain ESM so `node --test` and the
 * Nitro bundler can both consume it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const APP_NAME = "God's Eye View";
export const APP_THEME_COLOR = "#0a0a0f";
export const APP_BACKGROUND_COLOR = "#000000";
export const APP_ICON_180 = "/icon-180.png";
export const APP_ICON_512 = "/icon-512.png";
export const MANIFEST_PATH = "/manifest.webmanifest";
export const OG_SITE_REL_PATH = "src/lib/og/site.json";
/** Open Graph `og:type` values this app may emit; anything else falls back here. */
export const OG_DEFAULT_TYPE = "website";
const OG_VALID_TYPES = new Set(["website", "article"]);

const SHARE_META_KEYS = new Set([
  "og:title",
  "og:description",
  "og:image",
  "og:image:width",
  "og:image:height",
  "og:type",
  "og:url",
  "og:site_name",
  "twitter:card",
  "twitter:title",
  "twitter:image",
  "twitter:description",
  "x:game:image",
  "x:game:image:width",
  "x:game:image:height",
]);

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Inverse of escapeHtml. Decode &amp; last so a single pass undoes one encode. */
function unescapeHtml(value) {
  return String(value)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** True for Vercel system domains. Envoy rewrites origin Host to these. */
function isVercelSystemHost(host) {
  return (
    host === "vercel.app" ||
    host.endsWith(".vercel.app") ||
    host === "vercel.com" ||
    host.endsWith(".vercel.com")
  );
}

/** Hostname suitable for absolute og:image URLs. */
export function publicAppHost(hostHeader) {
  const host = String(hostHeader ?? "")
    .split(",")[0]
    .trim()
    .split(":")[0]
    .toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) return "";
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return "";
  if (isVercelSystemHost(host)) return "";
  return host;
}

/**
 * Published deployments use `VITE_PUBLIC_HOSTNAME` when the deployer injects
 * it; dev/preview fall back to the request host / X-Forwarded-Host.
 */
export function resolvePublicHost(hostHeader) {
  return publicAppHost(process.env?.VITE_PUBLIC_HOSTNAME) || publicAppHost(hostHeader);
}

/**
 * Canonical public URL of the site from `src/lib/og/site.json` (`"url"`).
 * `""` when unset or not an absolute http(s) URL. Unlike `publicAppHost` this
 * deliberately allows a `*.vercel.app` host: the canonical URL IS the
 * production deployment, so link unfurls (og:url / og:image) stay correct
 * even though the request Host header is a Vercel system domain.
 */
export function canonicalSiteUrl(site = {}) {
  const raw = String(site?.url ?? "").trim();
  if (!raw) return "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
  if (!parsed.hostname || !parsed.hostname.includes(".")) return "";
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(parsed.hostname)) return "";
  return `${parsed.origin}${parsed.pathname || "/"}`;
}

/** `https://host[:port]` origin of `canonicalSiteUrl(site)`, or "". */
export function canonicalOgOrigin(site = {}) {
  const canonical = canonicalSiteUrl(site);
  if (!canonical) return "";
  try {
    return new URL(canonical).origin;
  } catch {
    return "";
  }
}

/**
 * Inline `og:type` must be a real Open Graph type — `x:game` (a legacy
 * game-card value) is not one and link scrapers mis-handle it. Unknown types
 * normalise to `website`.
 */
export function resolveOgType(site = {}) {
  const raw = String(site?.type ?? "").trim().toLowerCase();
  return OG_VALID_TYPES.has(raw) ? raw : OG_DEFAULT_TYPE;
}

/** `og:site_name`: explicit `site.siteName`, else the product name. */
export function resolveOgSiteName(site = {}, appName = APP_NAME) {
  const fromSite = String(site?.siteName ?? "").trim();
  if (fromSite) return fromSite;
  return String(appName ?? "").trim() || APP_NAME;
}

/** Paths that can carry an app document (vs assets / API / internals). */
export function isDocumentPath(pathname) {
  const path = String(pathname ?? "");
  return (
    !path.startsWith("/api/") &&
    !path.startsWith("/@") &&
    !path.startsWith("/node_modules") &&
    !/\.[a-z0-9]+$/i.test(path)
  );
}

/** The web-app manifest served at `MANIFEST_PATH`. */
export function renderWebManifest() {
  return JSON.stringify(
    {
      name: APP_NAME,
      short_name: APP_NAME,
      id: "/",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: APP_BACKGROUND_COLOR,
      theme_color: APP_THEME_COLOR,
      icons: [
        { src: APP_ICON_180, sizes: "180x180", type: "image/png" },
        { src: APP_ICON_512, sizes: "512x512", type: "image/png", purpose: "any" },
      ],
    },
    null,
    2,
  );
}

export function pwaHeadTags(appName = APP_NAME) {
  return [
    // Standalone display comes from the manifest ("display": "standalone");
    // the legacy *-web-app-capable metas it replaces are deliberately absent.
    ["manifest", `<link rel="manifest" href="${MANIFEST_PATH}">`],
    ["apple-touch-icon", `<link rel="apple-touch-icon" href="${APP_ICON_180}">`],
    [
      "apple-mobile-web-app-title",
      `<meta name="apple-mobile-web-app-title" content="${escapeHtml(appName)}">`,
    ],
    [
      "apple-mobile-web-app-status-bar-style",
      '<meta name="apple-mobile-web-app-status-bar-style" content="black">',
    ],
    ["theme-color", `<meta name="theme-color" content="${APP_THEME_COLOR}">`],
  ];
}

export function readXCreator() {
  const fromProcess = typeof process !== "undefined" ? process.env?.X_CREATOR : "";
  return String(fromProcess ?? "").trim();
}

export function readXCreatorId() {
  const fromProcess = typeof process !== "undefined" ? process.env?.X_CREATOR_ID : "";
  return String(fromProcess ?? "").trim();
}

export function xCreatorHeadTags(creator = readXCreator(), creatorId = readXCreatorId()) {
  const name = String(creator ?? "").trim();
  const id = String(creatorId ?? "").trim();
  if (!name || !id) return [];
  return [
    `<meta property="x:creator" content="${escapeHtml(name)}">`,
    `<meta property="x:creator:id" content="${escapeHtml(id)}">`,
  ];
}

export function readOgSite(cwd = process.cwd()) {
  try {
    const raw = readFileSync(join(cwd, OG_SITE_REL_PATH), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Public path of an on-disk share card, or "" if neither file exists. */
export function ogCardPublicPath(cwd = process.cwd()) {
  if (existsSync(join(cwd, "public/og.jpg"))) return "/og.jpg";
  if (existsSync(join(cwd, "public/og.png"))) return "/og.png";
  return "";
}

function detectCustomOgCard(cwd = process.cwd(), site = {}) {
  if (ogCardPublicPath(cwd)) return true;
  // The deployed function has no public/: trust a bake that already saw the file.
  return siteHasCustomCard(site) || Boolean(String(site.image ?? "").trim());
}

/** Snapshot for Vite/Nitro to bake into the server bundle (Vercel has no workspace FS). */
export function snapshotOgIdentity(cwd = process.cwd()) {
  const site = { ...readOgSite(cwd) };
  const disk = ogCardPublicPath(cwd);
  if (disk) {
    site.card = "custom";
    site.image = disk;
  } else {
    // site.json `card=custom` without a file must not bake a 404 /og.jpg URL.
    if (siteHasCustomCard(site)) delete site.card;
    if (site.image) delete site.image;
  }
  if (existsSync(join(cwd, "public/x-banner.jpg"))) {
    site.banner = site.banner || "/x-banner.jpg";
  }
  return { site };
}

export function customOgAssetPath(cwd = process.cwd()) {
  return ogCardPublicPath(cwd) || "/og.jpg";
}

export function titleFromDocument(html) {
  const match = String(html ?? "").match(/<title\b[^>]*>([^<]*)<\/title>/i);
  return match ? unescapeHtml(match[1]).trim() : "";
}

/** Content of the document's `<meta name="description">`, unescaped; "" if absent. */
export function descriptionFromDocument(html) {
  const tags = String(html ?? "").match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const name = /\bname\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    if (!name || name[2].trim().toLowerCase() !== "description") continue;
    const content = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag);
    if (content) return unescapeHtml(content[2]).trim();
  }
  return "";
}

/** `og:description`: an explicit `site.description`, else the document meta description. */
export function resolveOgDescription(site = {}, documentDescription = "") {
  const fromSite = String(site?.description ?? "").trim();
  if (fromSite) return fromSite;
  return String(documentDescription ?? "").trim();
}

export function resolveOgTitle(site = {}, appName = APP_NAME, documentTitle = "") {
  const fromSite = String(site.title ?? "").trim();
  if (fromSite) return fromSite;
  const fromDoc = String(documentTitle ?? "").trim();
  if (fromDoc) return fromDoc;
  const fromArg = String(appName ?? "").trim();
  return fromArg || APP_NAME;
}

export function siteHasCustomCard(site = {}) {
  return String(site.card ?? "").toLowerCase() === "custom";
}

/** Preview: public/og.jpg|png on disk. Deployed: the bake (`card=custom` / `image`). */
export function resolveOgCardAsset(site = {}, cwd = process.cwd()) {
  return (
    ogCardPublicPath(cwd) ||
    (detectCustomOgCard(cwd, site) ? String(site.image ?? "").trim() || "/og.jpg" : "")
  );
}

/** Stamp `card=custom` when public/og.jpg or public/og.png is on disk. */
function applyCustomCardFromFs(site, cwd) {
  const disk = ogCardPublicPath(cwd);
  if (!disk) return site;
  return { ...site, card: "custom", image: disk };
}

export function ogHeadTags({
  host = "",
  appName = APP_NAME,
  site = {},
  documentTitle = "",
  documentDescription = "",
  cwd = process.cwd(),
} = {}) {
  const title = resolveOgTitle(site, appName, documentTitle);
  const description = resolveOgDescription(site, documentDescription);
  const publicHost = resolvePublicHost(host);
  // Share-image origin: explicit deploy hostname > a real public request host
  // > the canonical production URL in site.json. Vercel system hosts and bare
  // IPs are rejected as origins, so production unfurls need that fallback.
  const imageOrigin = publicHost ? `https://${publicHost}` : canonicalOgOrigin(site);
  const canonicalUrl = canonicalSiteUrl(site);
  const siteName = resolveOgSiteName(site, appName);
  const tags = [
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta property="og:type" content="${resolveOgType(site)}">`,
    `<meta property="og:site_name" content="${escapeHtml(siteName)}">`,
  ];
  if (canonicalUrl) {
    tags.push(`<meta property="og:url" content="${escapeHtml(canonicalUrl)}">`);
  }
  if (description) {
    tags.push(`<meta property="og:description" content="${escapeHtml(description)}">`);
    tags.push(`<meta name="twitter:description" content="${escapeHtml(description)}">`);
  }
  const asset = resolveOgCardAsset(site, cwd);
  if (imageOrigin && asset) {
    const path = asset.startsWith("/") ? asset : `/${asset}`;
    const imageUrl = `${imageOrigin}${path}`;
    tags.push(`<meta property="og:image" content="${escapeHtml(imageUrl)}">`);
    tags.push(`<meta property="og:image:width" content="1200">`);
    tags.push(`<meta property="og:image:height" content="630">`);
    tags.push(`<meta name="twitter:image" content="${escapeHtml(imageUrl)}">`);
    // Legacy X game-card feed banner: only for a site that still declares the
    // x:game type (this app emits og:type=website and does not).
    const banner = String(site.banner ?? "").trim();
    if (banner && String(site.type ?? "").trim().toLowerCase() === "x:game") {
      const bannerUrl = `${imageOrigin}${banner.startsWith("/") ? banner : `/${banner}`}`;
      tags.push(`<meta property="x:game:image" content="${escapeHtml(bannerUrl)}">`);
      tags.push(`<meta property="x:game:image:width" content="1200">`);
      tags.push(`<meta property="x:game:image:height" content="264">`);
    }
  }
  return tags;
}

export function stripShareMetaTags(html) {
  return String(html).replace(/<meta\b[^>]*>/gi, (tag) => {
    const attrs = [...tag.matchAll(/\b(?:property|name)\s*=\s*["']([^"']+)["']/gi)];
    for (const match of attrs) {
      if (SHARE_META_KEYS.has(String(match[1]).toLowerCase())) return "";
    }
    return tag;
  });
}

function insertAfterHeadOpen(html, snippet) {
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (open) => `${open}${snippet}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (open) => `${open}<head>${snippet}</head>`);
  }
  return `<!doctype html><html><head>${snippet}</head>${html}`;
}

function insertBeforeHeadClose(html, snippet) {
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${snippet}</head>`);
  return insertAfterHeadOpen(html, snippet);
}

export function normalizeHeadContext(ctx = {}) {
  const cwd = ctx.cwd ?? process.cwd();
  // Middleware passes a baked `site`. Still consult the workspace so a
  // public/og.jpg generated after that snapshot (or missed by a wrong cwd)
  // wins over the baked placeholder. A deployed function has no public/ to
  // read, so a correct bake is unchanged.
  const site = applyCustomCardFromFs(
    ctx.site !== undefined ? ctx.site : snapshotOgIdentity(cwd).site,
    cwd,
  );
  const appName = resolveOgTitle(site, ctx.appName ?? APP_NAME);
  return {
    appName,
    creator: ctx.creator ?? readXCreator(),
    creatorId: ctx.creatorId ?? readXCreatorId(),
    host: ctx.host ?? "",
    cwd,
    site,
  };
}

export function injectPwaHead(html, ctx = {}) {
  if (typeof html !== "string") return html;
  const { site, creator, creatorId, host, cwd } = normalizeHeadContext(ctx);
  const documentTitle = titleFromDocument(html);
  const appName = resolveOgTitle(site, ctx.appName ?? APP_NAME, documentTitle);
  let next = stripShareMetaTags(html);

  const missing = pwaHeadTags(appName)
    .filter(([key]) => {
      if (key === "manifest") return !next.includes(`href="${MANIFEST_PATH}"`);
      if (key === "apple-touch-icon") return !next.includes(`href="${APP_ICON_180}"`);
      return !next.includes(`name="${key}"`);
    })
    .map(([, tag]) => tag);

  next = insertAfterHeadOpen(
    next,
    ogHeadTags({
      host,
      appName,
      site,
      documentTitle,
      documentDescription: descriptionFromDocument(next),
      cwd,
    }).join(""),
  );

  const creatorTags = xCreatorHeadTags(creator, creatorId);
  if (creatorTags.length > 0) {
    const hasCreator =
      next.includes('property="x:creator" content=') ||
      next.includes("property='x:creator' content=");
    if (!hasCreator) missing.push(creatorTags[0]);
    if (!next.includes('property="x:creator:id"')) missing.push(creatorTags[1]);
  }

  if (missing.length === 0) return next;
  return insertBeforeHeadClose(next, missing.join(""));
}

function findHeadClose(buf) {
  const at = buf.toString("latin1").search(/<\/head>/i);
  return at;
}

/**
 * Streaming head injector: buffers only until `</head>` (ASCII marker; never
 * appears inside a UTF-8 continuation byte), overwrites share-card metas,
 * then passes later chunks through so streaming SSR keeps streaming.
 */
export function createHeadInjector(ctx = {}) {
  const normalized = normalizeHeadContext(ctx);

  /** @type {Buffer[]} */
  let pending = [];
  let done = false;

  const apply = (html) =>
    injectPwaHead(html, {
      appName: normalized.appName,
      creator: normalized.creator,
      creatorId: normalized.creatorId,
      host: normalized.host,
      cwd: normalized.cwd,
      site: normalized.site,
    });

  return {
    /** @param {Uint8Array | string} chunk @returns {Buffer[]} chunks ready to emit */
    push(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (done) return [buf];
      pending.push(buf);
      const joined = Buffer.concat(pending);
      const at = findHeadClose(joined);
      if (at === -1) return [];
      done = true;
      pending = [];
      const closeLen = joined.toString("latin1", at).match(/^<\/head>/i)[0].length;
      const head = apply(joined.subarray(0, at + closeLen).toString("utf8"));
      return [Buffer.concat([Buffer.from(head, "utf8"), joined.subarray(at + closeLen)])];
    },
    /** @returns {Buffer[]} whatever is still buffered (no `</head>` seen) */
    flush() {
      if (done || pending.length === 0) return [];
      const rest = Buffer.concat(pending);
      pending = [];
      done = true;
      return [Buffer.from(apply(rest.toString("utf8")), "utf8")];
    },
  };
}
