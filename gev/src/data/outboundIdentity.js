// @ts-nocheck
/**
 * Single outbound request identity for the gods-eye-view-grok keyless proxies.
 *
 * Every server-side request this app makes to a public upstream (CelesTrak,
 * Nominatim / Photon / Overpass, adsb.lol, GBFS, CCTV feeds, Radio Browser,
 * Google News RSS, GDELT, Digitraffic AIS, Wikipedia / Wikidata) identifies
 * itself as this deployment — `GodsEyeView/0.1` with the Kytosyn repo as the
 * contact point — never as the upstream author's project or with no contact
 * at all.
 *
 * Nominatim's usage policy and CelesTrak's bulk-download etiquette both ask
 * for a descriptive User-Agent that names the actual application and gives a
 * way to reach the operator, so proxies that want a per-proxy tag build it
 * with `userAgent(tag)` instead of writing their own literal.
 *
 * @module outboundIdentity
 */

/** Contact / operator URL for this deployment (also used as Referer). */
export const OUTBOUND_REPO_URL = 'https://github.com/Kytosyn/gods-eye-view-grok';

/** Application token shared by every outbound User-Agent. */
export const OUTBOUND_APPLICATION = 'GodsEyeView/0.1';

/** Default outbound User-Agent: `GodsEyeView/0.1 (+<repo>)`. */
export const OUTBOUND_USER_AGENT = `${OUTBOUND_APPLICATION} (+${OUTBOUND_REPO_URL})`;

/** Outbound Referer for upstreams whose policy asks for one (Nominatim). */
export const OUTBOUND_REFERER = OUTBOUND_REPO_URL;

/**
 * Build a per-proxy descriptive User-Agent:
 * `GodsEyeView/0.1 (<tag>; +https://github.com/Kytosyn/gods-eye-view-grok)`.
 *
 * The tag is reduced to `[A-Za-z0-9._/-]` (and capped at 48 chars) so a caller
 * can never smuggle header-breaking characters into the value. An empty tag
 * returns the plain {@link OUTBOUND_USER_AGENT}.
 *
 * @param {string} [tag] short proxy identifier, e.g. `celestrak-proxy`.
 * @returns {string}
 */
export function userAgent(tag) {
  const clean = String(tag ?? '')
    .replace(/[^A-Za-z0-9._/-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  if (!clean) return OUTBOUND_USER_AGENT;
  return `${OUTBOUND_APPLICATION} (${clean}; +${OUTBOUND_REPO_URL})`;
}
