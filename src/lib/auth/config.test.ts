import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTH_ENV,
  authFlagEnabled,
  processEnvReader,
  resolveAuthConfig,
} from "./config.ts";

function reader(env: Record<string, string | undefined>) {
  return processEnvReader(env);
}

const FULL_ENV = {
  VITE_AUTH_ENABLED: "true",
  AUTH_ISSUER: "https://idp.example.com/",
  AUTH_CLIENT_ID: "unit-test-client-id",
  AUTH_CLIENT_SECRET: "unit-test-client-secret",
};

describe("authFlagEnabled", () => {
  it("is fail-closed: only an explicit 'true' enables sign-in", () => {
    assert.equal(authFlagEnabled("true"), true);
    assert.equal(authFlagEnabled("false"), false);
    assert.equal(authFlagEnabled("TRUE"), false);
    assert.equal(authFlagEnabled("1"), false);
    assert.equal(authFlagEnabled(""), false);
    assert.equal(authFlagEnabled(undefined), false);
  });
});

describe("resolveAuthConfig", () => {
  it("is off with no env at all (shipped default)", () => {
    assert.deepEqual(resolveAuthConfig(reader({})), {
      enabled: false,
      issuer: undefined,
      clientId: undefined,
      clientSecret: undefined,
      configured: false,
    });
  });

  it("is not configured from the flag alone — credentials are required", () => {
    const config = resolveAuthConfig(reader({ VITE_AUTH_ENABLED: "true" }));
    assert.equal(config.enabled, true);
    assert.equal(config.configured, false);
  });

  it("is off when credentials are supplied but the flag is not 'true'", () => {
    const config = resolveAuthConfig(
      reader({ ...FULL_ENV, VITE_AUTH_ENABLED: "false" }),
    );
    assert.equal(config.enabled, false);
    assert.equal(config.configured, false);
  });

  it("fails closed when any single credential is missing", () => {
    for (const key of [AUTH_ENV.issuer, AUTH_ENV.clientId, AUTH_ENV.clientSecret]) {
      const env: Record<string, string | undefined> = { ...FULL_ENV, [key]: undefined };
      assert.equal(resolveAuthConfig(reader(env)).configured, false, `missing ${key}`);
    }
    // Whitespace-only counts as unset.
    for (const key of [AUTH_ENV.issuer, AUTH_ENV.clientId, AUTH_ENV.clientSecret]) {
      const env: Record<string, string | undefined> = { ...FULL_ENV, [key]: "   " };
      assert.equal(resolveAuthConfig(reader(env)).configured, false, `blank ${key}`);
    }
  });

  it("is configured when the flag and all three credentials are supplied", () => {
    const config = resolveAuthConfig(reader(FULL_ENV));
    assert.equal(config.enabled, true);
    assert.equal(config.configured, true);
    assert.equal(config.issuer, "https://idp.example.com");
    assert.equal(config.clientId, "unit-test-client-id");
    assert.equal(config.clientSecret, "unit-test-client-secret");
  });
});

describe("processEnvReader", () => {
  it("trims values and treats empty strings as unset", () => {
    const read = processEnvReader({ A: "  x  ", B: "   ", C: undefined });
    assert.equal(read("A"), "x");
    assert.equal(read("B"), undefined);
    assert.equal(read("C"), undefined);
  });
});
