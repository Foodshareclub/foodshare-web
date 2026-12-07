/** Configuration for the read-only ops API. Nothing here is a secret. */
export interface OpsConfig {
  enabled: boolean;
  logflareUrl: string;
  logflareSource: string;
  logflareTimeoutMs: number;
  fetchLimit: number;
  defaultWindowMs: number;
  maxWindowMs: number;
  evidence: {
    studio: string;
    grafana: string;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function positiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** `true`/`1` are the only ways to enable the surface. Everything else is off. */
export function enabledFromEnv(raw: string | undefined): boolean {
  return raw === "true" || raw === "1";
}

export function loadConfig(
  env: (key: string) => string | undefined = (key) => Deno.env.get(key),
): OpsConfig {
  const studioDomain = env("STUDIO_DOMAIN") || "studio.foodshare.club";
  const grafanaDomain = env("GRAFANA_DOMAIN") || "analytics.foodshare.club";
  return {
    enabled: enabledFromEnv(env("OPS_API_ENABLED")),
    logflareUrl: env("OPS_LOGFLARE_URL") || env("LOGFLARE_URL") || "http://analytics:4000",
    logflareSource: env("OPS_LOGFLARE_SOURCE") || "deno-relay-logs",
    logflareTimeoutMs: positiveInt(env("OPS_LOGFLARE_TIMEOUT_MS"), 8_000, 1_000, 20_000),
    fetchLimit: positiveInt(env("OPS_LOG_FETCH_LIMIT"), 500, 50, 1_000),
    defaultWindowMs: positiveInt(env("OPS_LOG_DEFAULT_WINDOW_MINUTES"), 15, 1, 1_440) * 60_000,
    maxWindowMs: positiveInt(env("OPS_LOG_MAX_WINDOW_HOURS"), 24, 1, DAY_MS / 3_600_000) *
      3_600_000,
    evidence: {
      studio: `https://${studioDomain}`,
      grafana: `https://${grafanaDomain}`,
    },
  };
}
