/**
 * Auth configuration contract (client-safe — no server imports).
 *
 * Sign-in is FAIL-CLOSED: it stays off unless the deployer BOTH sets
 * `VITE_AUTH_ENABLED=true` AND supplies its own OAuth issuer + client
 * credentials (`AUTH_ISSUER`, `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`). No
 * credentials or issuer defaults ship in this repo; with any piece missing the
 * app runs as the shared dev user (see `verify.server.ts`).
 */

export const AUTH_ENV = {
  enabled: "VITE_AUTH_ENABLED",
  issuer: "AUTH_ISSUER",
  clientId: "AUTH_CLIENT_ID",
  clientSecret: "AUTH_CLIENT_SECRET",
} as const;

/** Read one env var; empty/whitespace counts as unset. */
export type EnvReader = (key: string) => string | undefined;

export type AuthConfig = {
  /** True only for an explicit `VITE_AUTH_ENABLED=true`; unset or anything else is off. */
  enabled: boolean;
  /** Configured OAuth/OIDC issuer, trailing slashes removed. */
  issuer: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
  /** True only when enabled AND issuer + client id + client secret are all present. */
  configured: boolean;
};

/** The flag predicate `client.ts` / `server.ts` / `scripts/check-auth-invariant.mjs` apply. */
export function authFlagEnabled(value: string | undefined): boolean {
  return value === "true";
}

/** Wrap a `process.env`-like record as an {@link EnvReader}. */
export function processEnvReader(
  source: Record<string, string | undefined> = process.env,
): EnvReader {
  return (key) => {
    const value = source[key]?.trim();
    return value ? value : undefined;
  };
}

/** Resolve the auth configuration from the environment. */
export function resolveAuthConfig(readEnv: EnvReader): AuthConfig {
  const enabled = authFlagEnabled(readEnv(AUTH_ENV.enabled));
  const issuer = readEnv(AUTH_ENV.issuer)?.replace(/\/+$/, "") || undefined;
  const clientId = readEnv(AUTH_ENV.clientId);
  const clientSecret = readEnv(AUTH_ENV.clientSecret);
  return {
    enabled,
    issuer,
    clientId,
    clientSecret,
    configured: enabled && Boolean(issuer && clientId && clientSecret),
  };
}
