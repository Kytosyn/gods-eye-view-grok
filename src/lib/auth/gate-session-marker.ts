/**
 * Client-readable marker for gate-materialized sessions (zero-click sessions
 * minted by `gate-session.server.ts` from a verified gate identity header).
 * Signing out of a gate session is a no-op — the next request re-materializes
 * it from the identity header — so `UserButton` uses this to hide its sign-out
 * control.
 * `__Host-` prefixed like the other auth cookies: browsers reject a `__Host-`
 * cookie carrying a `Domain`, so an untrusted sibling app on the same parent
 * domain cannot plant a parent-domain copy that the host-only clear could
 * never expire.
 * Client-safe: no server imports.
 */
export const GATE_SESSION_MARKER_COOKIE = "__Host-gate_session";

export function hasGateSessionMarker(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie
    .split(";")
    .some((pair) => pair.trim().startsWith(`${GATE_SESSION_MARKER_COOKIE}=`));
}
