/**
 * Observability Tests
 *
 * Tests for span tracing, SLI counters, Prometheus metrics, and traced fetch.
 */

import { assertEquals, assertExists } from "@std/assert";
import {
  clearSpans,
  getMemoryStats,
  getSLICounters,
  getSpans,
  recordSLI,
  startSpan,
} from "../_shared/performance.ts";
import { formatPrometheusMetrics } from "../_shared/prometheus.ts";
import {
  generatePrometheusMetrics as generateApiPrometheusMetrics,
} from "../api-v1-metrics/lib/prometheus.ts";
import {
  getMetricsSummary as getDatabaseMetricsSummary,
  summarizeMetricsWindow,
} from "../_shared/metrics.ts";
import { clearContext, createContext } from "../_shared/context.ts";
import { tracedFetch } from "../_shared/traced-fetch.ts";

// =============================================================================
// Span Tracing Tests
// =============================================================================

Deno.test("startSpan: records duration on end", () => {
  clearSpans();
  const span = startSpan("test.operation");
  // Simulate some work
  const result = span.end({ key: "value" });
  assertExists(result.durationMs);
  assertEquals(result.operation, "test.operation");
  assertEquals(result.status, "ok");
  assertEquals(result.metadata?.key, "value");
});

Deno.test("startSpan: marks error status when metadata has error", () => {
  clearSpans();
  const span = startSpan("test.error.op");
  const result = span.end({ error: "something failed" });
  assertEquals(result.status, "error");
});

Deno.test("getSpans: returns all spans for current request", () => {
  clearSpans();
  startSpan("op1").end();
  startSpan("op2").end();
  startSpan("op3").end();
  const spans = getSpans();
  assertEquals(spans.length, 3);
  assertEquals(spans[0].operation, "op1");
  assertEquals(spans[2].operation, "op3");
});

Deno.test("spans: capped at 100 per request", () => {
  clearSpans();
  for (let i = 0; i < 110; i++) {
    startSpan(`op_${i}`).end();
  }
  const spans = getSpans();
  assertEquals(spans.length, 100);
  assertEquals(spans[0].operation, "op_0");
  assertEquals(spans[99].operation, "op_99");
});

Deno.test("clearSpans: resets span array", () => {
  clearSpans();
  startSpan("test").end();
  assertEquals(getSpans().length, 1);
  clearSpans();
  assertEquals(getSpans().length, 0);
});

// =============================================================================
// SLI Counter Tests
// =============================================================================

Deno.test("recordSLI: increments request count", () => {
  const handler = "test-sli-req-count";
  recordSLI(handler, 50, false);
  recordSLI(handler, 100, false);
  const counters = getSLICounters();
  const data = counters.get(handler);
  assertExists(data);
  assertEquals(data.requestCount, 2);
  assertEquals(data.errorCount, 0);
  assertEquals(data.totalDurationMs, 150);
});

Deno.test("recordSLI: increments error count for errors", () => {
  const handler = "test-sli-errors";
  recordSLI(handler, 50, false);
  recordSLI(handler, 200, true);
  recordSLI(handler, 300, true);
  const counters = getSLICounters();
  const data = counters.get(handler);
  assertExists(data);
  assertEquals(data.requestCount, 3);
  assertEquals(data.errorCount, 2);
});

Deno.test("recordSLI: latency buckets assigned correctly for fast request", () => {
  const handler = "test-sli-bucket-fast";
  recordSLI(handler, 50, false); // 50ms <= 100, 250, 500, 1000, 3000, +Inf
  const counters = getSLICounters();
  const data = counters.get(handler)!;
  assertEquals(data.latencyBuckets["le100"], 1);
  assertEquals(data.latencyBuckets["le250"], 1);
  assertEquals(data.latencyBuckets["le500"], 1);
  assertEquals(data.latencyBuckets["le1000"], 1);
  assertEquals(data.latencyBuckets["le3000"], 1);
  assertEquals(data.latencyBuckets["leInf"], 1);
});

Deno.test("recordSLI: latency buckets assigned correctly for medium request", () => {
  const handler = "test-sli-bucket-medium";
  recordSLI(handler, 300, false); // 300ms > 100, 250 but <= 500, 1000, 3000, +Inf
  const counters = getSLICounters();
  const data = counters.get(handler)!;
  assertEquals(data.latencyBuckets["le100"], 0);
  assertEquals(data.latencyBuckets["le250"], 0);
  assertEquals(data.latencyBuckets["le500"], 1);
  assertEquals(data.latencyBuckets["le1000"], 1);
  assertEquals(data.latencyBuckets["le3000"], 1);
  assertEquals(data.latencyBuckets["leInf"], 1);
});

Deno.test("recordSLI: latency buckets assigned correctly for slow request", () => {
  const handler = "test-sli-bucket-slow";
  recordSLI(handler, 5000, false); // 5000ms > all boundaries, only +Inf
  const counters = getSLICounters();
  const data = counters.get(handler)!;
  assertEquals(data.latencyBuckets["le100"], 0);
  assertEquals(data.latencyBuckets["le250"], 0);
  assertEquals(data.latencyBuckets["le500"], 0);
  assertEquals(data.latencyBuckets["le1000"], 0);
  assertEquals(data.latencyBuckets["le3000"], 0);
  assertEquals(data.latencyBuckets["leInf"], 1);
});

// =============================================================================
// Memory telemetry
//
// Supabase's edge runtime returns `rss: 0` from `Deno.memoryUsage()`. The
// health payload and the Prometheus export must not publish that as a reading:
// a constant zero says "no resident memory" and is indistinguishable from a
// probe that stopped working.
// =============================================================================

const MB = 1024 * 1024;

function memoryReading(rss: number): Deno.MemoryUsage {
  return { rss, heapTotal: 20 * MB, heapUsed: 12 * MB, external: 3 * MB };
}

Deno.test("getMemoryStats: omits rss when the runtime did not measure one", () => {
  const stats = getMemoryStats(memoryReading(0));

  // The old behaviour returned `rss: 0`, which this assertion rejects.
  assertEquals("rss" in stats, false);
  // The measured fields are unchanged by the omission.
  assertEquals(stats.heapUsed, 12);
  assertEquals(stats.heapTotal, 20);
  assertEquals(stats.external, 3);
});

Deno.test("getMemoryStats: reports rss when the runtime measured one", () => {
  const stats = getMemoryStats(memoryReading(120 * MB));

  assertEquals(stats.rss, 120);
});

Deno.test("formatPrometheusMetrics: omits the rss gauge when memory was not measured", () => {
  const output = formatPrometheusMetrics(() => memoryReading(0));

  assertEquals(output.includes("foodshare_memory_rss_bytes"), false);
  // The rest of the memory section survives, so the absence is specific.
  assertEquals(output.includes("foodshare_memory_heap_used_bytes 12582912"), true);
});

Deno.test("formatPrometheusMetrics: exports the rss gauge when memory was measured", () => {
  const output = formatPrometheusMetrics(() => memoryReading(120 * MB));

  assertEquals(output.includes("foodshare_memory_rss_bytes 125829120"), true);
});

// =============================================================================
// Health metrics availability
//
// `metrics.api_requests` is client-reported telemetry: the edge layer never
// writes its own requests to it. A zero-row window is therefore not a
// measurement of API traffic, and /full must not publish it as a zero.
// =============================================================================

type MetricsClient = NonNullable<Parameters<typeof getDatabaseMetricsSummary>[1]>;

function metricsClient(
  row: { total_requests: number; error_rate: number } | undefined,
  p95Latency: number,
): MetricsClient {
  return {
    rpc: (name: string) =>
      Promise.resolve(
        name === "get_error_rate"
          ? { data: row ? [row] : [], error: null }
          : { data: p95Latency, error: null },
      ),
  } as unknown as MetricsClient;
}

Deno.test("summarizeMetricsWindow: a zero-row window is unavailable, not zero traffic", () => {
  assertEquals(summarizeMetricsWindow({ total_requests: 0, error_rate: 0 }, 0), null);
  assertEquals(summarizeMetricsWindow(undefined, 0), null);
});

Deno.test("summarizeMetricsWindow: keeps a window that has rows", () => {
  assertEquals(summarizeMetricsWindow({ total_requests: 4, error_rate: 25.5 }, 120), {
    errorRate: 25.5,
    p95Latency: 120,
    totalRequests: 4,
  });
});

Deno.test("getMetricsSummary: an injected zero-row window is unavailable", async () => {
  const summary = await getDatabaseMetricsSummary(
    5,
    metricsClient({ total_requests: 0, error_rate: 0 }, 0),
  );

  assertEquals(summary, null);
});

Deno.test("getMetricsSummary: reports windows that contain client-reported rows", async () => {
  const summary = await getDatabaseMetricsSummary(
    5,
    metricsClient({ total_requests: 4, error_rate: 25.5 }, 120),
  );

  assertEquals(summary, { errorRate: 25.5, p95Latency: 120, totalRequests: 4 });
});

function apiMetricsStats(
  requestMetricsAvailable: boolean,
  activeUsersAvailable: boolean = true,
): Parameters<typeof generateApiPrometheusMetrics>[1] {
  return {
    errorRate5m: 0,
    errorRate1h: 0,
    errorRate24h: 0,
    activeUsers5m: 0,
    activeUsers1h: 0,
    activeUsers24h: 0,
    requestCount5m: 0,
    requestCount1h: 0,
    requestCount24h: 0,
    requestMetricsAvailable,
    activeUsersAvailable,
  };
}

Deno.test("api-v1-metrics: omits request families when client telemetry is unavailable", () => {
  const output = generateApiPrometheusMetrics([], apiMetricsStats(false));

  assertEquals(output.includes("foodshare_request_metrics_available 0"), true);
  assertEquals(output.includes("foodshare_request_count"), false);
  assertEquals(output.includes("foodshare_error_rate"), false);
});

Deno.test("api-v1-metrics: omits active users when the profile read failed", () => {
  const output = generateApiPrometheusMetrics([], apiMetricsStats(true, false));

  assertEquals(output.includes("foodshare_active_users"), false);
});

Deno.test("api-v1-metrics: exports request families in percent when telemetry is available", () => {
  const output = generateApiPrometheusMetrics([], apiMetricsStats(true));

  assertEquals(output.includes("foodshare_request_metrics_available 1"), true);
  assertEquals(output.includes('foodshare_request_count{window="5m"} 0'), true);
  assertEquals(output.includes('foodshare_error_rate{window="5m"} 0'), true);
  assertEquals(output.includes("Error rate as percent (0-100)"), true);
});

// =============================================================================
// Prometheus Format Tests
// =============================================================================

Deno.test("formatPrometheusMetrics: includes valid metric names and types", () => {
  // Record some data so Prometheus has something to format
  recordSLI("test-prom-handler", 150, false);

  const output = formatPrometheusMetrics();

  // Check for required Prometheus format elements
  assertEquals(output.includes("# HELP foodshare_http_requests_total"), true);
  assertEquals(
    output.includes("# TYPE foodshare_http_requests_total counter"),
    true,
  );
  assertEquals(output.includes("# HELP foodshare_errors_total"), true);
  assertEquals(output.includes("# TYPE foodshare_errors_total counter"), true);
  assertEquals(
    output.includes(
      'foodshare_http_requests_total{handler="test-prom-handler"}',
    ),
    true,
  );
  // Output should end with newline
  assertEquals(output.endsWith("\n"), true);
});

Deno.test("formatPrometheusMetrics: exports a valid latency histogram", () => {
  recordSLI("test-prom-hist", 250, false);
  const output = formatPrometheusMetrics();
  assertEquals(
    output.includes("# TYPE foodshare_http_request_duration_ms histogram"),
    true,
  );
  assertEquals(
    output.includes("# TYPE foodshare_http_request_duration_ms_bucket"),
    false,
  );
  assertEquals(
    output.includes("foodshare_http_request_duration_ms_bucket"),
    true,
  );
  assertEquals(output.includes('le="+Inf"'), true);
  assertEquals(
    output.includes(
      'foodshare_http_request_duration_ms_sum{handler="test-prom-hist"} 250',
    ),
    true,
  );
  assertEquals(
    output.includes(
      'foodshare_http_request_duration_ms_count{handler="test-prom-hist"} 1',
    ),
    true,
  );
});

Deno.test("formatPrometheusMetrics: includes error severity breakdown", () => {
  const output = formatPrometheusMetrics();
  assertEquals(
    output.includes('foodshare_errors_total{severity="critical"}'),
    true,
  );
  assertEquals(output.includes('foodshare_errors_total{severity="low"}'), true);
});

// =============================================================================
// Traced Fetch Tests
// =============================================================================

Deno.test("tracedFetch: creates span and forwards context headers", async () => {
  clearSpans();

  // Create request context so headers are available
  const mockRequest = new Request("http://localhost/test", { method: "GET" });
  const ctx = createContext(mockRequest, "test-service");

  // Save original fetch and mock it
  const originalFetch = globalThis.fetch;
  let capturedHeaders: Headers | undefined;

  globalThis.fetch = async (
    _input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    capturedHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    const response = await tracedFetch("https://example.com/api/test", {
      method: "GET",
    }, "test.external.api");

    assertEquals(response.status, 200);

    // Verify span was created
    const spans = getSpans();
    assertEquals(spans.length >= 1, true);
    const fetchSpan = spans.find((s) => s.operation === "test.external.api");
    assertExists(fetchSpan);
    assertEquals(fetchSpan.status, "ok");
    assertExists(fetchSpan.durationMs);

    // Verify context headers were forwarded
    assertExists(capturedHeaders);
    const headers = capturedHeaders as Headers;
    assertEquals(headers.get("X-Request-Id"), ctx.requestId);
    assertEquals(headers.get("X-Correlation-Id"), ctx.correlationId);
  } finally {
    globalThis.fetch = originalFetch;
    clearContext();
    clearSpans();
  }
});
