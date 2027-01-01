import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  APP_ICON_180,
  APP_ICON_512,
  APP_NAME,
  APP_THEME_COLOR,
  MANIFEST_PATH,
  OG_DEFAULT_TYPE,
  canonicalOgOrigin,
  canonicalSiteUrl,
  createHeadInjector,
  descriptionFromDocument,
  injectPwaHead,
  isDocumentPath,
  publicAppHost,
  pwaHeadTags,
  renderWebManifest,
  resolveOgCardAsset,
  resolveOgDescription,
  resolveOgType,
  resolveOgSiteName,
  snapshotOgIdentity,
  xCreatorHeadTags,
} from "./pwa-chrome-shared.mjs";

const TEMPLATE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// This app ships src/lib/og/site.json and public/og.jpg, which the injector
// reads from cwd. Pure injector tests that pass their own site must not
// inherit the workspace identity, so their default cwd is an empty dir.
const EMPTY_CWD = mkdtempSync(join(tmpdir(), "gev-chrome-empty-"));
const inject = (html, ctx = {}) => injectPwaHead(html, { cwd: EMPTY_CWD, ...ctx });

const SANDBOX_CHROME_RE = /grok|__grok|\/grok-app-builder\/|grok-project-id/i;

test("injects the product manifest, icons and OG tags before </head>", () => {
  const out = inject("<html><head><title>x</title></head><body></body></html>");
  assert.match(out, new RegExp(`rel="manifest" href="${MANIFEST_PATH}"`));
  assert.match(out, new RegExp(`rel="apple-touch-icon" href="${APP_ICON_180}"`));
  assert.match(out, /name="apple-mobile-web-app-title" content="x"/);
  assert.match(out, new RegExp(`name="theme-color" content="${APP_THEME_COLOR}"`));
  assert.match(out, /name="twitter:card" content="summary_large_image"/);
  assert.match(out, /property="og:title" content="x"/);
  assert.ok(out.indexOf("manifest") < out.indexOf("</head>"));
});

test("never emits sandbox chrome or third-party scripts", () => {
  const out = inject("<html><head><title>God's Eye View</title></head></html>", {
    appName: "God's Eye View",
    host: "gev.example.com",
    creator: "@alice",
    creatorId: "42",
    site: { title: "God's Eye View", type: "x:game", card: "custom", image: "/og.jpg" },
  });
  assert.doesNotMatch(out, SANDBOX_CHROME_RE);
  // The injector deals in head tags only — it must never add a <script>.
  assert.doesNotMatch(out, /<script\b/i);
});

test("sandbox-only ctx keys are ignored", () => {
  const out = inject("<html><head></head></html>", {
    appName: "Demo",
    projectId: "proj-123",
  });
  assert.doesNotMatch(out, SANDBOX_CHROME_RE);
  assert.doesNotMatch(out, /data-project-id/);
});

test("pwaHeadTags carries the product manifest and own icons", () => {
  const tags = pwaHeadTags();
  const manifest = tags.find(([key]) => key === "manifest");
  assert.equal(manifest[1], `<link rel="manifest" href="${MANIFEST_PATH}">`);
  const icon = tags.find(([key]) => key === "apple-touch-icon");
  assert.equal(icon[1], `<link rel="apple-touch-icon" href="${APP_ICON_180}">`);
  assert.ok(!APP_ICON_180.includes("__grok"));
  assert.ok(!APP_ICON_512.includes("__grok"));
});

test("renders the web-app manifest for this product", () => {
  const raw = renderWebManifest();
  assert.doesNotMatch(raw, SANDBOX_CHROME_RE);
  const manifest = JSON.parse(raw);
  assert.equal(manifest.name, "God's Eye View");
  assert.equal(manifest.short_name, "God's Eye View");
  assert.equal(manifest.id, "/");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, APP_THEME_COLOR);
  assert.deepEqual(
    manifest.icons.map((icon) => icon.src),
    [APP_ICON_180, APP_ICON_512],
  );
});

test("manifest and icon files exist in public/", () => {
  assert.ok(readFileSync(join(TEMPLATE_ROOT, `public${APP_ICON_180}`)).length > 100);
  assert.ok(readFileSync(join(TEMPLATE_ROOT, `public${APP_ICON_512}`)).length > 100);
  assert.equal(existsSync(join(TEMPLATE_ROOT, "public/__grok")), false);
});

test("omits x:creator tags without both creator values", () => {
  assert.deepEqual(xCreatorHeadTags("", "42"), []);
  assert.deepEqual(xCreatorHeadTags("@alice", ""), []);
  const out = inject("<html><head></head></html>", {
    appName: "Demo",
    creator: "@alice",
    creatorId: "",
  });
  assert.doesNotMatch(out, /property="x:creator"/);
});

test("injects x:creator tags when both creator values are set", () => {
  const out = inject("<html><head></head></html>", {
    appName: "Demo",
    creator: "@alice",
    creatorId: "42",
  });
  assert.match(out, /property="x:creator" content="@alice"/);
  assert.match(out, /property="x:creator:id" content="42"/);
});

test("escapes x:creator values", () => {
  const tags = xCreatorHeadTags('\'"><script>', '1" onclick="alert(1)');
  assert.equal(
    tags[0],
    '<meta property="x:creator" content="&#39;&quot;&gt;&lt;script&gt;">',
  );
  assert.equal(
    tags[1],
    '<meta property="x:creator:id" content="1&quot; onclick=&quot;alert(1)">',
  );
});

test("does not duplicate x:creator tags", () => {
  const ctx = { appName: "Demo", creator: "@alice", creatorId: "42" };
  const once = inject("<html><head></head></html>", ctx);
  const twice = inject(once, ctx);
  assert.equal(once, twice);
  assert.equal(twice.split('property="x:creator" content=').length - 1, 1);
  assert.equal(twice.split('property="x:creator:id"').length - 1, 1);
});

test("head chrome overwrites share-card metas and always sets og:title", () => {
  const html =
    '<html><head><title>Hello World</title><meta property="og:title" content="Old"><meta name="twitter:card" content="summary"></head></html>';
  const out = inject(html, { appName: "Demo" });
  assert.match(out, /name="twitter:card" content="summary_large_image"/);
  assert.match(out, /property="og:title" content="Hello World"/);
  assert.doesNotMatch(out, /content="Old"/);
  assert.doesNotMatch(out, /content="summary"/);
  assert.equal(out.split('name="twitter:card"').length - 1, 1);
  assert.equal(out.split('property="og:title"').length - 1, 1);
  assert.doesNotMatch(out, /property="og:image"/);
});

test("does not duplicate twitter:card or og:title", () => {
  const once = inject("<html><head><title>Hello World</title></head></html>");
  const twice = inject(once);
  assert.equal(once, twice);
  assert.equal(twice.split('name="twitter:card"').length - 1, 1);
  assert.equal(twice.split('property="og:title"').length - 1, 1);
});

test("a baked site.image is treated as a custom card", () => {
  const out = inject("<html><head></head></html>", {
    host: "gev.example.com",
    cwd: mkdtempSync(join(tmpdir(), "gev-og-image-only-")),
    site: { title: "Pixel Nova", image: "/og.jpg" },
  });
  assert.match(out, /property="og:image" content="https:\/\/gev\.example\.com\/og\.jpg"/);
});

test("baked identity does not need a workspace filesystem", () => {
  const empty = mkdtempSync(join(tmpdir(), "gev-og-empty-"));
  const out = inject("<html><head></head></html>", {
    host: "gev.example.com",
    cwd: empty,
    site: { title: "Pixel Nova", type: "x:game", card: "custom" },
  });
  assert.match(out, /property="og:title" content="Pixel Nova"/);
  // x:game is not a valid Open Graph type: it normalises to website.
  assert.match(out, /property="og:type" content="website"/);
  assert.doesNotMatch(out, /property="og:type" content="x:game"/);
  assert.match(out, /property="og:image" content="https:\/\/gev\.example\.com\/og\.jpg"/);
});

test("a public card file wins over a baked site without card=custom", () => {
  const root = mkdtempSync(join(tmpdir(), "gev-og-card-"));
  mkdirSync(join(root, "public"));
  writeFileSync(join(root, "public/og.jpg"), "x");
  const out = inject("<html><head></head></html>", {
    host: "gev.example.com",
    cwd: root,
    site: {},
  });
  assert.match(out, /property="og:image" content="https:\/\/gev\.example\.com\/og\.jpg"/);
});

test("public/og.png wins when jpg is absent", () => {
  const root = mkdtempSync(join(tmpdir(), "gev-og-png-"));
  mkdirSync(join(root, "public"));
  writeFileSync(join(root, "public/og.png"), "x");
  const out = inject("<html><head></head></html>", {
    host: "gev.example.com",
    cwd: root,
    site: { title: "Pixel Nova" },
  });
  assert.match(out, /property="og:image" content="https:\/\/gev\.example\.com\/og\.png"/);
});

test("resolveOgCardAsset: disk file, then bake, then empty", () => {
  const empty = mkdtempSync(join(tmpdir(), "gev-og-none-"));
  assert.equal(resolveOgCardAsset({}, empty), "");
  assert.equal(resolveOgCardAsset({ title: "X" }, empty), "");

  const baked = resolveOgCardAsset({ card: "custom", image: "/og.jpg" }, empty);
  assert.equal(baked, "/og.jpg");

  const root = mkdtempSync(join(tmpdir(), "gev-og-disk-"));
  mkdirSync(join(root, "public"));
  writeFileSync(join(root, "public/og.jpg"), "x");
  assert.equal(resolveOgCardAsset({}, root), "/og.jpg");
  assert.equal(resolveOgCardAsset({ card: "custom", image: "/other.png" }, root), "/og.jpg");
});

test("without a share card no og:image is invented", () => {
  const out = inject("<html><head></head></html>", {
    host: "gev.example.com",
    cwd: mkdtempSync(join(tmpdir(), "gev-og-none2-")),
    site: { title: "Pixel Nova" },
  });
  assert.match(out, /property="og:title" content="Pixel Nova"/);
  assert.doesNotMatch(out, /property="og:image"/);
});

test("snapshotOgIdentity stamps card=custom from a public card file", () => {
  const root = mkdtempSync(join(tmpdir(), "gev-og-snap-"));
  mkdirSync(join(root, "public"));
  writeFileSync(join(root, "public/og.jpg"), "x");
  const { site } = snapshotOgIdentity(root);
  assert.equal(site.card, "custom");
  assert.equal(site.image, "/og.jpg");
  assert.equal(site.banner, undefined);
});

test("snapshotOgIdentity stamps banner from public/x-banner.jpg", () => {
  const root = mkdtempSync(join(tmpdir(), "gev-og-banner-"));
  mkdirSync(join(root, "public"));
  writeFileSync(join(root, "public/x-banner.jpg"), "x");
  const { site } = snapshotOgIdentity(root);
  assert.equal(site.banner, "/x-banner.jpg");
});

test("this repo bakes its own share card, title and canonical URL", () => {
  const { site } = snapshotOgIdentity(TEMPLATE_ROOT);
  assert.equal(site.title, APP_NAME);
  assert.equal(site.card, "custom");
  assert.equal(site.image, "/og.jpg");
  assert.equal(site.type, "website");
  assert.equal(site.url, "https://gods-eye-view-grok.vercel.app/");
});

test("emits x:game:image for a public host when site.banner is set", () => {
  const html = '<html><head><meta property="x:game:image" content="old"></head></html>';
  const out = inject(html, {
    host: "gev.example.com",
    site: { title: "Pixel Nova", type: "x:game", card: "custom", banner: "/x-banner.jpg" },
  });
  assert.match(
    out,
    /property="x:game:image" content="https:\/\/gev\.example\.com\/x-banner\.jpg"/,
  );
  assert.match(out, /property="x:game:image:width" content="1200"/);
  assert.match(out, /property="x:game:image:height" content="264"/);
  assert.doesNotMatch(out, /content="old"/);
  assert.equal(out.split('property="x:game:image"').length - 1, 1);
});

test("does not emit x:game:image without a public host or banner", () => {
  const noHost = inject("<html><head></head></html>", {
    site: { banner: "/x-banner.jpg" },
  });
  assert.doesNotMatch(noHost, /x:game:image/);
  const noBanner = inject("<html><head></head></html>", {
    host: "gev.example.com",
    site: { type: "x:game", card: "custom" },
  });
  assert.doesNotMatch(noBanner, /x:game:image/);
});

test("rejects Vercel system hosts as og:image origins", () => {
  assert.equal(publicAppHost("01a020b6-803a-71a2-bb47-e2bec57eb9a2-662k8x1l1-xai-org.vercel.app"), "");
  assert.equal(publicAppHost("demo.vercel.app:443"), "");
  assert.equal(publicAppHost("vercel.app"), "");
  assert.equal(publicAppHost("gev.example.com"), "gev.example.com");
});

test("VITE_PUBLIC_HOSTNAME wins over request Host for og:image", () => {
  const prev = process.env.VITE_PUBLIC_HOSTNAME;
  process.env.VITE_PUBLIC_HOSTNAME = "gods-eye-view.example.com";
  try {
    const vercelHost = inject("<html><head><title>RACK</title></head></html>", {
      host: "01a020b6-803a-71a2-bb47-e2bec57eb9a2-662k8x1l1-xai-org.vercel.app",
      site: { title: "RACK", card: "custom" },
    });
    assert.match(
      vercelHost,
      /property="og:image" content="https:\/\/gods-eye-view\.example\.com\/og\.jpg"/,
    );
    assert.doesNotMatch(vercelHost, /vercel\.app/);

    const otherPublicHost = inject("<html><head><title>RACK</title></head></html>", {
      host: "custom.example.com",
      site: { title: "RACK", card: "custom" },
    });
    assert.match(
      otherPublicHost,
      /property="og:image" content="https:\/\/gods-eye-view\.example\.com\/og\.jpg"/,
    );
    assert.doesNotMatch(otherPublicHost, /custom\.example\.com/);
  } finally {
    if (prev === undefined) delete process.env.VITE_PUBLIC_HOSTNAME;
    else process.env.VITE_PUBLIC_HOSTNAME = prev;
  }
});

test("vercel Host without a public hostname emits no og:image", () => {
  const prev = process.env.VITE_PUBLIC_HOSTNAME;
  delete process.env.VITE_PUBLIC_HOSTNAME;
  try {
    const out = inject("<html><head><title>RACK</title></head></html>", {
      host: "01a020b6-803a-71a2-bb47-e2bec57eb9a2-662k8x1l1-xai-org.vercel.app",
      site: { title: "RACK", card: "custom" },
    });
    assert.doesNotMatch(out, /property="og:image"/);
    assert.doesNotMatch(out, /vercel\.app/);
  } finally {
    if (prev === undefined) delete process.env.VITE_PUBLIC_HOSTNAME;
    else process.env.VITE_PUBLIC_HOSTNAME = prev;
  }
});

test("document title entities are not double-escaped on og:title", () => {
  const out = inject("<html><head><title>Cats &amp; Dogs</title></head></html>");
  assert.match(out, /property="og:title" content="Cats &amp; Dogs"/);
  assert.doesNotMatch(out, /Cats &amp;amp; Dogs/);
});

test("site.json title wins over the document title", () => {
  const out = inject("<html><head><title>Fallback</title></head></html>", {
    site: { title: "Pixel Nova" },
  });
  assert.match(out, /property="og:title" content="Pixel Nova"/);
});

test("injects into documents with no head element", () => {
  const out = inject("<html><body>hi</body></html>", { appName: "Solo" });
  assert.match(out, /<head>/);
  assert.match(out, /property="og:title" content="Solo"/);
  assert.match(out, /<\/head>/);
});

test("is idempotent", () => {
  const once = inject("<html><head></head></html>", { appName: "Demo" });
  const twice = inject(once, { appName: "Demo" });
  assert.equal(once, twice);
});

test("uses the app name in the injected title tag", () => {
  const out = inject("<html><head></head></html>", { appName: "Demo" });
  assert.match(out, /apple-mobile-web-app-title" content="Demo"/);
});

test("streaming injector handles </head> split across chunks", () => {
  const injector = createHeadInjector({ cwd: EMPTY_CWD, appName: "Demo" });
  const chunks = [
    ...injector.push("<html><head><title>x</title></he"),
    ...injector.push("ad><body>hello</body></html>"),
  ];
  const out = Buffer.concat(chunks).toString("utf8");
  assert.match(out, /rel="manifest"/);
  assert.ok(out.indexOf("manifest") < out.indexOf("</head>"));
  assert.match(out, /<body>hello<\/body>/);
  assert.doesNotMatch(out, SANDBOX_CHROME_RE);
  assert.deepEqual(injector.flush(), []);
});

test("streaming injector matches </HEAD> case-insensitively", () => {
  const injector = createHeadInjector({ cwd: EMPTY_CWD, appName: "Demo" });
  const chunks = [
    ...injector.push("<html><HEAD><title>x</title></HE"),
    ...injector.push("AD><body>hello</body></html>"),
  ];
  const out = Buffer.concat(chunks).toString("utf8");
  assert.match(out, /property="og:title" content="x"/);
  assert.match(out, /<body>hello<\/body>/);
});

test("streaming injector passes post-head chunks through untouched", () => {
  const injector = createHeadInjector({ cwd: EMPTY_CWD });
  injector.push("<html><head></head>");
  const [tail] = injector.push("<body>tail</body>");
  assert.equal(tail.toString("utf8"), "<body>tail</body>");
});

test("streaming injector falls back when no </head> is seen", () => {
  const injector = createHeadInjector({ cwd: EMPTY_CWD });
  assert.deepEqual(injector.push("<html><head>"), []);
  const out = Buffer.concat(injector.flush()).toString("utf8");
  assert.match(out, /rel="manifest"/);
});

test("filters non-document paths", () => {
  assert.equal(isDocumentPath("/"), true);
  assert.equal(isDocumentPath("/app"), true);
  assert.equal(isDocumentPath("/api/thing"), false);
  assert.equal(isDocumentPath(MANIFEST_PATH), false);
  assert.equal(isDocumentPath("/icon-180.png"), false);
});

// Tripwires: the deployed path only works if Nitro scans server/ — an
// accidental edit that drops serverDir or the middleware file would otherwise
// fail silently.
test("vite config keeps the nitro serverDir wiring and registers the chrome plugin", () => {
  const viteConfig = readFileSync(join(TEMPLATE_ROOT, "vite.config.ts"), "utf8");
  assert.match(viteConfig, /serverDir:\s*"\.\/server"/);
  assert.match(viteConfig, /pwaChromePlugin\(\)/);
  assert.doesNotMatch(viteConfig, SANDBOX_CHROME_RE);
});

test("nitro middleware serves the product manifest and bakes the og identity", () => {
  const middleware = readFileSync(join(TEMPLATE_ROOT, "server/middleware/pwa-chrome.ts"), "utf8");
  assert.match(middleware, /MANIFEST_PATH/);
  assert.match(middleware, /renderWebManifest\(\)/);
  assert.match(middleware, /virtual:og-identity/);
  assert.doesNotMatch(middleware, SANDBOX_CHROME_RE);
  const plugin = readFileSync(join(TEMPLATE_ROOT, "scripts/pwa-chrome-plugin.mjs"), "utf8");
  assert.match(plugin, /virtual:og-identity/);
  assert.match(plugin, /snapshotOgIdentity/);
  assert.doesNotMatch(plugin, SANDBOX_CHROME_RE);
  // The sandbox install tutorial and its icon assets are gone.
  assert.equal(existsSync(join(TEMPLATE_ROOT, "scripts/install-page.html")), false);
});

test("root document links the product manifest and icon", () => {
  const root = readFileSync(join(TEMPLATE_ROOT, "src/routes/__root.tsx"), "utf8");
  assert.match(root, /rel: "manifest", href: "\/manifest\.webmanifest"/);
  assert.match(root, /rel: "apple-touch-icon", href: "\/icon-180\.png"/);
  assert.doesNotMatch(root, SANDBOX_CHROME_RE);
});

// --- canonical OG identity (CoS review cycle 6) ---------------------------

test("resolveOgType normalises to a valid Open Graph type", () => {
  assert.equal(OG_DEFAULT_TYPE, "website");
  assert.equal(resolveOgType({}), "website");
  assert.equal(resolveOgType({ type: "website" }), "website");
  assert.equal(resolveOgType({ type: "Article" }), "article");
  assert.equal(resolveOgType({ type: "x:game" }), "website");
  assert.equal(resolveOgType({ type: "profile" }), "website");
});

test("canonicalSiteUrl accepts an absolute public URL and rejects junk", () => {
  assert.equal(
    canonicalSiteUrl({ url: "https://gods-eye-view-grok.vercel.app/" }),
    "https://gods-eye-view-grok.vercel.app/",
  );
  assert.equal(canonicalSiteUrl({ url: "https://example.com" }), "https://example.com/");
  assert.equal(canonicalSiteUrl({ url: "https://example.com/app" }), "https://example.com/app");
  assert.equal(
    canonicalOgOrigin({ url: "https://gods-eye-view-grok.vercel.app/" }),
    "https://gods-eye-view-grok.vercel.app",
  );
  assert.equal(canonicalSiteUrl({}), "");
  assert.equal(canonicalSiteUrl({ url: "/relative" }), "");
  assert.equal(canonicalSiteUrl({ url: "javascript:alert(1)" }), "");
  assert.equal(canonicalSiteUrl({ url: "http://127.0.0.1:8080/" }), "");
  assert.equal(canonicalSiteUrl({ url: "ftp://example.com/" }), "");
  assert.equal(canonicalOgOrigin({}), "");
});

test("descriptionFromDocument unescapes the meta description and ignores other metas", () => {
  assert.equal(
    descriptionFromDocument(
      '<meta name="viewport" content="width=device-width"><meta name="description" content="Cats &amp; &quot;dogs&quot;">',
    ),
    'Cats & "dogs"',
  );
  assert.equal(descriptionFromDocument("<meta name=\"description\" content='single quoted'>"), "single quoted");
  assert.equal(descriptionFromDocument("<html><head><title>x</title></head></html>"), "");
});

test("resolveOgDescription prefers site.description, then the document meta", () => {
  assert.equal(resolveOgDescription({ description: "Site" }, "Doc"), "Site");
  assert.equal(resolveOgDescription({}, "Doc"), "Doc");
  assert.equal(resolveOgDescription({}, ""), "");
});

test("resolveOgSiteName falls back to the product name", () => {
  assert.equal(resolveOgSiteName({}, "Demo"), "Demo");
  assert.equal(resolveOgSiteName({ siteName: "Pixel Nova" }, "Demo"), "Pixel Nova");
  assert.equal(resolveOgSiteName({}), APP_NAME);
});

test("canonical url drives og:url and the og:image origin on Vercel system hosts", () => {
  const prev = process.env.VITE_PUBLIC_HOSTNAME;
  delete process.env.VITE_PUBLIC_HOSTNAME;
  try {
    const out = inject("<html><head><title>God's Eye View</title></head></html>", {
      host: "01a020b6-803a-71a2-bb47-e2bec57eb9a2-662k8x1l1-xai-org.vercel.app",
      cwd: EMPTY_CWD,
      site: {
        title: "God's Eye View",
        type: "website",
        url: "https://gods-eye-view-grok.vercel.app/",
        card: "custom",
        image: "/og.jpg",
      },
    });
    assert.match(out, /property="og:type" content="website"/);
    assert.match(out, /property="og:url" content="https:\/\/gods-eye-view-grok\.vercel\.app\/"/);
    assert.match(out, /property="og:site_name" content="God&#39;s Eye View"/);
    assert.match(out, /name="twitter:title" content="God&#39;s Eye View"/);
    assert.match(out, /property="og:image" content="https:\/\/gods-eye-view-grok\.vercel\.app\/og\.jpg"/);
    assert.match(out, /name="twitter:image" content="https:\/\/gods-eye-view-grok\.vercel\.app\/og\.jpg"/);
    assert.equal(out.split('property="og:image"').length - 1, 1);
    assert.doesNotMatch(out, /662k8x1l1/);
  } finally {
    if (prev === undefined) delete process.env.VITE_PUBLIC_HOSTNAME;
    else process.env.VITE_PUBLIC_HOSTNAME = prev;
  }
});

test("a public request host beats the canonical URL for og:image, canonical keeps og:url", () => {
  const prev = process.env.VITE_PUBLIC_HOSTNAME;
  delete process.env.VITE_PUBLIC_HOSTNAME;
  try {
    const out = inject("<html><head></head></html>", {
      host: "gev.example.com",
      cwd: EMPTY_CWD,
      site: {
        title: "God's Eye View",
        type: "website",
        url: "https://gods-eye-view-grok.vercel.app/",
        card: "custom",
        image: "/og.jpg",
      },
    });
    assert.match(out, /property="og:image" content="https:\/\/gev\.example\.com\/og\.jpg"/);
    assert.match(out, /property="og:url" content="https:\/\/gods-eye-view-grok\.vercel\.app\/"/);
  } finally {
    if (prev === undefined) delete process.env.VITE_PUBLIC_HOSTNAME;
    else process.env.VITE_PUBLIC_HOSTNAME = prev;
  }
});

test("og:description and twitter:description reuse the document meta description", () => {
  const html =
    '<html><head><title>God\'s Eye View</title><meta name="description" content="A spy-satellite simulator — live aircraft &amp; ships."></head></html>';
  const out = inject(html);
  assert.match(out, /property="og:description" content="A spy-satellite simulator — live aircraft &amp; ships\."/);
  assert.match(out, /name="twitter:description" content="A spy-satellite simulator — live aircraft &amp; ships\."/);
  assert.equal(out.split('property="og:description"').length - 1, 1);
  assert.equal(inject(out), out, "injecting twice must not duplicate or drift the share metas");
});

test("the repo's own document head carries the full canonical share identity", () => {
  const prev = process.env.VITE_PUBLIC_HOSTNAME;
  delete process.env.VITE_PUBLIC_HOSTNAME;
  try {
    const description =
      "A spy-satellite simulator in the browser — live aircraft, ships, satellites, and public cameras on a photorealistic 3D globe.";
    const out = injectPwaHead(
      `<html><head><title>God&#39;s Eye View</title><meta name="description" content="${description}"></head></html>`,
      {
        cwd: TEMPLATE_ROOT,
        host: "gods-eye-view-grok.vercel.app",
        site: snapshotOgIdentity(TEMPLATE_ROOT).site,
      },
    );
    assert.match(out, /property="og:type" content="website"/);
    assert.doesNotMatch(out, /property="og:type" content="x:game"/);
    assert.match(out, /property="og:url" content="https:\/\/gods-eye-view-grok\.vercel\.app\/"/);
    assert.match(out, /property="og:site_name" content="God&#39;s Eye View"/);
    assert.match(out, /property="og:image" content="https:\/\/gods-eye-view-grok\.vercel\.app\/og\.jpg"/);
    assert.match(out, /name="twitter:image" content="https:\/\/gods-eye-view-grok\.vercel\.app\/og\.jpg"/);
    assert.ok(out.includes(`property="og:description" content="${description}"`));
    assert.ok(out.includes(`name="twitter:description" content="${description}"`));
    assert.doesNotMatch(out, /x:game:image/);
  } finally {
    if (prev === undefined) delete process.env.VITE_PUBLIC_HOSTNAME;
    else process.env.VITE_PUBLIC_HOSTNAME = prev;
  }
});
