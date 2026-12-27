/**
 * `/metrics` response body for the `main` edge router (card t_5c89384e).
 *
 * Prometheus scrapes `functions:9000/metrics` (job `supabase-functions`),
 * which is served only to direct in-network callers — Kong-proxied requests
 * are answered 404 by the router's telemetry guard. That makes this path the
 * estate's open app-SLI scrape surface, so it serves two blocks:
 *
 * 1. The edge runtime's built-in `supabase_edge_runtime_*` families.
 * 2. The repo emitter contract (`_shared/prometheus.ts`):
 *    `foodshare_http_requests_total`, `foodshare_http_errors_total`,
 *    `foodshare_http_request_duration_ms_{bucket,sum,count}` and
 *    `foodshare_memory_heap_used_bytes` — the exact families the
 *    load-correlation dashboard queries.
 *
 * Unit contract: this surface reports milliseconds (`..._duration_ms`),
 * matching the dashboard's `histogram_quantile(... ..._ms_bucket ...)`
 * expressions. The Rust worker's `foodshare_http_request_duration_SECONDS_*`
 * family (job `foodshare-worker`) is a separate contract for a separate
 * target and is deliberately not reconciled here.
 *
 * Extracted from `index.ts` so the body assembly is testable without the
 * EdgeRuntime global; `index.ts` keeps the routing and dispatch wiring.
 */

import { formatPrometheusMetrics } from "../_shared/prometheus.ts";

/** The subset of `EdgeRuntime.getRuntimeMetrics()` this body renders. */
export interface RuntimeMetricSnapshot {
  activeUserWorkersCount?: number;
  retiredUserWorkersCount?: number;
  receivedRequestsCount?: number;
  handledRequestsCount?: number;
  mainWorkerHeapStats?: { usedHeapSize?: number };
}

const RUNTIME_FAMILIES: [string, string, (m: RuntimeMetricSnapshot) => unknown, string][] = [
  [
    "active_user_workers",
    "gauge",
    (m) => m.activeUserWorkersCount,
    "Currently active user workers.",
  ],
  [
    "retired_user_workers_total",
    "counter",
    (m) => m.retiredUserWorkersCount,
    "Retired user workers.",
  ],
  [
    "received_requests_total",
    "counter",
    (m) => m.receivedRequestsCount,
    "Received runtime requests.",
  ],
  [
    "handled_requests_total",
    "counter",
    (m) => m.handledRequestsCount,
    "Handled runtime requests.",
  ],
  [
    "main_worker_heap_used_bytes",
    "gauge",
    (m) => m.mainWorkerHeapStats?.usedHeapSize,
    "Main worker used heap in bytes.",
  ],
];

/** The `supabase_edge_runtime_*` exposition block, unchanged from the router. */
export function renderRuntimeMetricsBody(metric: RuntimeMetricSnapshot): string {
  return RUNTIME_FAMILIES
    .map(([name, type, read, help]) => ({ name, type, value: read(metric), help }))
    .filter((entry) => typeof entry.value === "number" && Number.isFinite(entry.value))
    .map(({ name, type, value, help }) =>
      `# HELP supabase_edge_runtime_${name} ${help}\n# TYPE supabase_edge_runtime_${name} ${type}\nsupabase_edge_runtime_${name} ${value}\n`
    )
    .join("");
}

/**
 * Full `/metrics` body: runtime built-ins plus the app SLI contract.
 *
 * The app block is omitted family-by-family when the isolate has no data yet
 * (a fresh router exports the heap gauge and nothing else until the first
 * dispatch is recorded), which is the truthful empty state, not a gap.
 */
export function renderMetricsBody(metric: RuntimeMetricSnapshot): string {
  return renderRuntimeMetricsBody(metric) + formatPrometheusMetrics();
}
