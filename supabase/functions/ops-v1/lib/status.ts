/** Read-only estate status assembled from existing Supabase telemetry. */
import { getSupabaseClient } from "../../_shared/supabase.ts";
import type { OpsConfig } from "./config.ts";

export interface HealthRow {
  service: string;
  status: string;
  response_time_ms?: number | null;
  created_at?: string | null;
}

export interface ServiceStatus {
  service: string;
  status: string;
  response_time_ms?: number | null;
  checked_at?: string | null;
  stale?: boolean;
}

export interface OpsStatus {
  api: { enabled: boolean; read_only: true; version: string };
  revision: string | null;
  health: "healthy" | "degraded" | "unhealthy" | "unknown";
  services: ServiceStatus[];
  active_incidents: [];
  incidents_available: false;
  backup: { status: "unknown"; available: false };
  logs: { store: "logflare"; source: string };
  evidence: { studio: string; grafana: string };
  generated_at: string;
}

const SHA = /^[0-9a-f]{40}$/i;

/** A health check older than this is reported as stale, not healthy. */
export const HEALTH_STALE_AFTER_MS = 15 * 60 * 1000;

export function revisionFromEnv(env: (key: string) => string | undefined): string | null {
  const value = env("SENTRY_RELEASE") || env("GITHUB_SHA") || env("GIT_SHA");
  return value && SHA.test(value) ? value : null;
}

/** Latest row per service. Rows arrive newest-first; the first wins. */
export function latestByService(
  rows: HealthRow[],
  now = Date.now(),
  staleAfterMs = HEALTH_STALE_AFTER_MS,
): ServiceStatus[] {
  const seen = new Set<string>();
  const out: ServiceStatus[] = [];
  for (const row of rows) {
    if (!row.service || seen.has(row.service)) continue;
    seen.add(row.service);
    const checkedAt = row.created_at ? Date.parse(row.created_at) : NaN;
    const stale = !Number.isFinite(checkedAt) || now - checkedAt > staleAfterMs;
    out.push({
      service: row.service,
      status: stale ? "stale" : row.status,
      response_time_ms: row.response_time_ms ?? null,
      checked_at: row.created_at ?? null,
      stale,
    });
  }
  return out.sort((a, b) => a.service.localeCompare(b.service));
}

export function summarizeHealth(services: ServiceStatus[]): OpsStatus["health"] {
  if (services.length === 0) return "unknown";
  if (services.some((service) => service.status === "unhealthy" || service.status === "down")) {
    return "unhealthy";
  }
  return services.some((service) => service.status !== "healthy") ? "degraded" : "healthy";
}

export interface StatusDeps {
  config: OpsConfig;
  env?: (key: string) => string | undefined;
  queryHealth?: () => Promise<HealthRow[]>;
  now?: Date;
}

async function readHealth(): Promise<HealthRow[]> {
  try {
    const { data, error } = await getSupabaseClient()
      .schema("metrics")
      .from("health_checks")
      .select("service,status,response_time_ms,created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return [];
    return (data ?? []) as HealthRow[];
  } catch {
    return [];
  }
}

export async function getStatus(deps: StatusDeps): Promise<OpsStatus> {
  const now = deps.now ?? new Date();
  const services = latestByService(await (deps.queryHealth ?? readHealth)(), now.getTime());
  return {
    api: { enabled: deps.config.enabled, read_only: true, version: "1" },
    revision: revisionFromEnv(deps.env ?? ((key) => Deno.env.get(key))),
    health: summarizeHealth(services),
    services,
    active_incidents: [],
    incidents_available: false,
    backup: { status: "unknown", available: false },
    logs: { store: "logflare", source: deps.config.logflareSource },
    evidence: deps.config.evidence,
    generated_at: now.toISOString(),
  };
}
