/**
 * Vault cache policy shared by the router's snapshot cache and the per-name
 * secret cache.
 *
 * Both layers spelled the same numbers themselves, so a change had to land
 * twice. One definition keeps the router and the per-name reads aging out and
 * backing off together.
 */

/** How long a successful read is served before the next refresh. */
export const VAULT_CACHE_TTL_MS = 5 * 60 * 1000;

/** How long a failed read suppresses the next attempt. */
export const VAULT_FAILURE_BACKOFF_MS = 30 * 1000;
