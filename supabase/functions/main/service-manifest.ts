/**
 * The functions the router can dispatch to.
 *
 * `isValidServiceName` answers "is this name shaped like a function?", not
 * "is this function deployed?". A name that passes validation and has no
 * directory is reported by the runtime as a worker that failed to boot, and
 * the router turns that into a 500 -- the same answer as a function that ran
 * and crashed. A typo, a removed function and an outage are then
 * indistinguishable, to a client and to whatever watches the 500s.
 *
 * A request-time listing of `/home/deno/functions` answers the same question,
 * and it does work in this image. It is still the wrong place for the
 * answer: it is a runtime permission the router does not otherwise need, and
 * its failure mode is a silent fall-through to the runtime, which is the 500
 * this removes. The list is part of the source instead, and the contract test
 * `main-service-manifest.test.ts` fails unless it is exactly the set of
 * function directories in this repository. Adding a function without adding
 * it here fails CI, before it can reach a deployment.
 */

/** The functions root inside the edge-runtime container (see compose.yaml). */
export const FUNCTIONS_ROOT = "/home/deno/functions";

/** Directories under the functions root that are not invocable functions. */
export const RESERVED_SERVICE_NAMES: readonly string[] = [
  "__tests__",
  "_shared",
  "main",
  "node_modules",
  "vendor",
];

/**
 * Every deployed function. Generated from the repository's function
 * directories; keep it sorted and keep the contract test green.
 */
export const SERVICE_NAMES: readonly string[] = [
  "api-v1-admin",
  "api-v1-ai",
  "api-v1-alerts",
  "api-v1-analytics",
  "api-v1-appeals",
  "api-v1-attestation",
  "api-v1-auth",
  "api-v1-cache",
  "api-v1-chat",
  "api-v1-consent",
  "api-v1-cover-search",
  "api-v1-donor-impact",
  "api-v1-email",
  "api-v1-engagement",
  "api-v1-feature-flags",
  "api-v1-forum",
  "api-v1-geocoding",
  "api-v1-health",
  "api-v1-household-footprint",
  "api-v1-images",
  "api-v1-localization",
  "api-v1-metrics",
  "api-v1-notifications",
  "api-v1-pantries",

  "api-v1-partner-lacf-sync",
  "api-v1-partner-sacramento-sync",
  "api-v1-privacy",
  "api-v1-products",
  "api-v1-profile",
  "api-v1-revenuecat",
  "api-v1-reviews",
  "api-v1-search",
  "api-v1-subscription",
  "api-v1-sync",
  "api-v1-tailscale-webhook",
  "api-v1-validation",
  "api-v1-vector-search",
  "api-v1-waste",
  "ops-v1",
  "telegram-bot-foodshare",
  "whatsapp-bot-foodshare",
];

const DEPLOYED = new Set(SERVICE_NAMES);

/** Whether a validated name is a function this deployment serves. */
export function isKnownService(name: string): boolean {
  return DEPLOYED.has(name);
}

/** The path the router dispatches a function by. One owner of the mount. */
export function functionPath(name: string): string {
  return `${FUNCTIONS_ROOT}/${name}`;
}
