import { execFileSync } from "node:child_process";
import { existsSync, cpSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { defineConfig, loadEnv } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { pwaChromePlugin } from "./scripts/pwa-chrome-plugin.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";
import { isMigrationFile } from "./scripts/migration-plan.mjs";
// @ts-expect-error vanilla GEV proxy plugin factory
import { gevClientDefines, gevProxyPlugins } from "./gev/vite.config.js";
// @ts-expect-error JS helper alongside the TS vite config
import { readCesiumVersion } from "./scripts/cesium-version.mjs";
// @ts-expect-error JS helper alongside the TS vite config
import { shortCommit } from "./gev/src/data/versionInfo.js";
// @ts-expect-error JS helper alongside the TS vite config
import { cesiumBasePath, cesiumBaseUrl } from "./gev/src/cesiumBase.js";

const workspaceRoot = fileURLToPath(new URL(".", import.meta.url));

/**
 * Cesium assets are served from `/cesium/<cesium-package-version>/`, read from
 * `node_modules/cesium/package.json`. The version segment is what lets the
 * deployment send `Cache-Control: immutable` for the whole tree: a Cesium
 * upgrade changes every URL instead of overwriting files an immutable cache
 * still holds.
 */
const CESIUM_VERSION = readCesiumVersion(workspaceRoot);
const CESIUM_BASE_PATH = cesiumBasePath(CESIUM_VERSION);
const CESIUM_BASE_URL = cesiumBaseUrl(CESIUM_VERSION);

/**
 * Deploy identity baked into the build. `VERCEL_GIT_COMMIT_SHA` is what Vercel
 * sets for the deployment being built; a local build falls back to
 * `git rev-parse --short HEAD`; a build with neither bakes "unknown" (the
 * deployed function also reads `VERCEL_GIT_COMMIT_SHA` at runtime, so prod
 * still reports its commit). `GET /api/version` and `<meta name="gev-commit">`
 * report this value.
 */
function resolveBuildCommit(): string {
  if (process.env.VERCEL_GIT_COMMIT_SHA) return process.env.VERCEL_GIT_COMMIT_SHA;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

const GEV_COMMIT = shortCommit(resolveBuildCommit());
const GEV_BUILT_AT = new Date().toISOString();

function ensureCesiumPublicAssets() {
  const src = join(workspaceRoot, "node_modules/cesium/Build/Cesium");
  const cesiumRoot = join(workspaceRoot, "public/cesium");
  const dest = join(cesiumRoot, CESIUM_VERSION);
  if (!existsSync(join(dest, "Workers"))) {
    cpSync(src, dest, { recursive: true });
  }
  // `public/cesium` is gitignored and fully generated: drop anything that is
  // not the current version so the build can never emit a second (stale)
  // Cesium tree beside the pinned one.
  for (const entry of readdirSync(cesiumRoot)) {
    if (entry !== CESIUM_VERSION) {
      rmSync(join(cesiumRoot, entry), { recursive: true, force: true });
    }
  }
}

function cesiumAssetsPlugin(): Plugin {
  return {
    name: "gev-cesium-assets",
    buildStart() {
      ensureCesiumPublicAssets();
    },
    configureServer(server) {
      ensureCesiumPublicAssets();
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0] ?? "";
        if (url.startsWith(CESIUM_BASE_URL)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
        next();
      });
    },
  };
}

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}


/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 *
 * Vite awaiting the hook puts this on time-to-first-render, so an app with no
 * migrations — no schema to apply — skips it entirely rather than paying for a
 * PGLite instance it never queries.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Live-preview OAuth popup — handled HERE so the agent never has to create a
 * `/auth/popup` route (and cannot break it by scaffolding a React page that
 * paints the full app shell in the popup).
 *
 * `signIn` (client.ts) opens `/auth/popup?providerId=…` in a top-level window.
 * This middleware runs before TanStack Start, calls `handleAuthPopupRequest`,
 * and returns the 302 / completion HTML. Deployed apps do not use the popup
 * (full-page OAuth redirect), so `apply: "serve"` is enough.
 */
function authPopupPlugin(): Plugin {
  return {
    name: "app-builder:auth-popup",
    apply: "serve",
    configureServer(server) {
      // Register immediately (not in a returned post-hook) so we run BEFORE
      // TanStack Start / the SPA HTML fallback. A model-authored
      // `src/routes/auth/popup.tsx` React page must never win this path.
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/auth/popup") {
            next();
            return;
          }
          if ((req.method ?? "GET").toUpperCase() !== "GET") {
            res.statusCode = 405;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Method Not Allowed");
            return;
          }

          const host = String(
            req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080",
          );
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );
          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          // Ensure Host is the public preview host so Better Auth's dynamic
          // baseURL / redirect_uri match the popup origin.
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: "GET",
            headers: requestHeaders,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/popup.server.ts")) as {
            handleAuthPopupRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthPopupRequest(request);

          res.statusCode = response.status;
          // Preserve multiple Set-Cookie headers (OAuth state + session).
          const setCookies =
            typeof response.headers.getSetCookie === "function"
              ? response.headers.getSetCookie()
              : [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          for (const cookie of setCookies) {
            res.appendHeader("set-cookie", cookie);
          }
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[app-builder] /auth/popup handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("auth popup failed");
          }
        }
      });
    },
  };
}

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// The dev server starts once `src/router.tsx` and `src/routes/` exist.
export default defineConfig(({ command, isPreview, mode }) => {
  const loadedRoot = loadEnv(mode, workspaceRoot, "");
  const loadedGev = loadEnv(mode, join(workspaceRoot, "gev"), "");
  for (const [key, val] of Object.entries({ ...loadedGev, ...loadedRoot })) {
    if (process.env[key] === undefined) process.env[key] = val;
  }

  return {
    server: {
      host: "0.0.0.0",
      port: 8080,
      strictPort: true,
      warmup: {
        clientFiles: [
          "./src/components/gods-eye-view.tsx",
          "./gev/src/bootCache.js",
          "./gev/src/main.js",
        ],
      },
      watch: {
        ignored: [
          "**/.git/**",
          "**/node_modules/**",
          "**/.gev-logs/**",
          "**/screenshots/**",
          "**/artifacts/**",
        ],
      },
    },
    preview: {
      host: "127.0.0.1",
      port: 8081,
      strictPort: true,
    },
    resolve: { tsconfigPaths: true },
    define: {
      ...gevClientDefines(),
      __GEV_CESIUM_VERSION__: JSON.stringify(CESIUM_VERSION),
      __GEV_CESIUM_BASE_URL__: JSON.stringify(CESIUM_BASE_URL),
      __GEV_COMMIT__: JSON.stringify(GEV_COMMIT),
      __GEV_BUILT_AT__: JSON.stringify(GEV_BUILT_AT),
    },
    ssr: {
      noExternal: ["cesium", "mersenne-twister"],
    },
    optimizeDeps: {
      include: [
        "cesium",
        "mersenne-twister",
        "egm96-universal",
        "satellite.js",
        "mgrs",
        "pbf",
        "@mapbox/vector-tile",
      ],
    },
    build: {
      chunkSizeWarningLimit: 4000,
    },
    plugins: [
      cesiumAssetsPlugin(),
      ...gevProxyPlugins(),
      pgliteBootstrapPlugin(),
    // Before tanstackStart so /auth/popup never falls through to the SPA.
    authPopupPlugin(),
    // Dev-only /__app-env, read by scripts/check-auth-invariant.mjs.
    appEnvPlugin(),
    // Manifest route + PWA/OG head chrome; runs before Start/Nitro.
    pwaChromePlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: "vercel",
            // Auto-registers server/middleware/* (the PWA install page +
            // manifest + head-tag middleware). Nitro v3 defaults serverDir to
            // false, so removing this silently unwires /?install=1 on deploys.
            serverDir: "./server",
            // The versioned Cesium tree is content-stable for a given Cesium
            // release, so the deployment can keep it in the browser/CDN cache
            // for a year. Emitted as a `headers` route ahead of the filesystem
            // handle in `.vercel/output/config.json`; `vercel.json` carries
            // the same rule for the platform config.
            routeRules: {
              [`${CESIUM_BASE_PATH}/**`]: {
                headers: { "cache-control": "public, max-age=31536000, immutable" },
              },
            },
          }),
        ]
      : []),
    viteReact(),
  ],
  };
});
