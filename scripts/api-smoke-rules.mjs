/**
 * Pure classification rules for scripts/api-smoke.mjs.
 *
 * Upstream outages that the proxy labels honestly are a distinct state from an
 * app/proxy failure: `PASS` (live data), `DEGRADED` (labelled upstream outage —
 * 503 `{degraded:true}` + Retry-After, or an explicit X-Flight-Degraded label)
 * and `FAIL` (anything opaque, e.g. the old 502 `{"error":"OpenSky proxy error"}`).
 * Kept out of api-smoke.mjs so the states are unit-tested without a network.
 *
 * @module api-smoke-rules
 */

/** Case-insensitive header read from a plain header map. */
function header(headers, name) {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === wanted) return String(value);
  }
  return "";
}

/**
 * Classify the `/api/opensky` probe outcome.
 *
 * @param {{status:number, headers?:Record<string,string>, json?:any}} res
 * @returns {{ok:boolean, state:'live'|'upstream-unavailable'|'error', detail:string, measured:object}}
 */
export function classifyOpenSkyAircraft({ status, headers = {}, json = null }) {
  const states = Array.isArray(json?.states) ? json.states.length : null;
  const source = header(headers, "x-flight-source") || "OpenSky Network";
  const coverage = header(headers, "x-flight-coverage") || null;
  if (status === 200 && states !== null) {
    return {
      ok: true,
      state: "live",
      detail: `status 200, states ${states}, source ${source}${coverage ? ` (${coverage})` : ""}`,
      measured: { states, source, coverage },
    };
  }
  const errorText = typeof json?.error === "string" ? json.error.trim() : "";
  const retryAfter = header(headers, "retry-after");
  const degradedHeader = header(headers, "x-flight-degraded");
  const labelled = status === 503
    && json?.degraded === true
    && errorText.length > 0
    && /^\d+$/.test(retryAfter)
    && degradedHeader === "upstream-unavailable";
  if (labelled) {
    return {
      ok: false,
      state: "upstream-unavailable",
      detail: `status 503, labelled upstream outage (${json?.reason || "unknown"}), retry ${retryAfter}s — ${errorText}`,
      measured: {
        status,
        reason: json?.reason ?? null,
        retryAfter: Number(retryAfter),
        error: errorText,
      },
    };
  }
  return {
    ok: false,
    state: "error",
    detail: `status ${status}, states ${states}${errorText ? `, error ${JSON.stringify(errorText)}` : ""}`,
    measured: { status, states, error: errorText || null },
  };
}

/**
 * Roll the per-check results up into the report counters. `degraded` is a
 * labelled upstream outage: it is neither a pass nor an app failure, and only
 * `failed` makes the smoke exit non-zero.
 *
 * @param {Array<{ok:boolean, state?:string}>} results
 */
export function summarizeSmokeResults(results = []) {
  const passed = results.filter((r) => r.ok).length;
  const degraded = results.filter((r) => !r.ok && r.state === "upstream-unavailable").length;
  const failed = results.length - passed - degraded;
  return { passed, degraded, failed, total: results.length };
}
