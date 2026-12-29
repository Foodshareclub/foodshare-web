import { assertEquals } from "@std/assert";
import { recordSLI } from "../_shared/performance.ts";
import { renderMetricsBody, renderRuntimeMetricsBody } from "../main/metrics-body.ts";

/**
 * Card t_5c89384e: the load-correlation dashboard's App-SLI panels query the
 * `_shared/prometheus.ts` contract, which previously had no open scrape
 * surface. `main`'s `/metrics` (scraped by the `supabase-functions` job) now
 * serves it. These tests pin the body assembly: runtime built-ins preserved,
 * app contract appended with the exact shapes the dashboard expressions
 * consume (`_bucket{handler,le}`, `errors_total`, `requests_total`, heap).
 */

const RUNTIME_METRIC = {
  activeUserWorkersCount: 2,
  retiredUserWorkersCount: 7,
  receivedRequestsCount: 100,
  handledRequestsCount: 98,
  mainWorkerHeapStats: { usedHeapSize: 12582912 },
};

Deno.test("renderRuntimeMetricsBody keeps the edge-runtime families verbatim", () => {
  const body = renderRuntimeMetricsBody(RUNTIME_METRIC);
  for (
    const line of [
      "supabase_edge_runtime_active_user_workers 2",
      "supabase_edge_runtime_retired_user_workers_total 7",
      "supabase_edge_runtime_received_requests_total 100",
      "supabase_edge_runtime_handled_requests_total 98",
      "supabase_edge_runtime_main_worker_heap_used_bytes 12582912",
    ]
  ) {
    assertEquals(body.includes(line), true, `missing runtime line: ${line}`);
  }
  assertEquals(body.includes("NaN"), false);
  assertEquals(body.includes("Infinity"), false);
});

Deno.test("renderRuntimeMetricsBody filters non-finite values", () => {
  const body = renderRuntimeMetricsBody({
    activeUserWorkersCount: Number.NaN,
    receivedRequestsCount: Number.POSITIVE_INFINITY,
    handledRequestsCount: 5,
  });
  assertEquals(body.includes("supabase_edge_runtime_active_user_workers"), false);
  assertEquals(body.includes("supabase_edge_runtime_received_requests_total"), false);
  assertEquals(body.includes("supabase_edge_runtime_handled_requests_total 5"), true);
});

Deno.test("renderMetricsBody appends the app SLI contract the dashboard queries", () => {
  // Distinct handler name so this test's counters never collide with other
  // suites sharing the process-level SLI map.
  const handler = "main-router-contract-test";
  recordSLI(handler, 42, false);
  recordSLI(handler, 260, true);

  const body = renderMetricsBody(RUNTIME_METRIC);

  // Runtime block still present (additive change, not a replacement).
  assertEquals(body.includes("supabase_edge_runtime_active_user_workers 2"), true);

  // Latency histogram: family TYPE + bucket samples with handler and le
  // labels, matching histogram_quantile(... by (le, handler)) on the panel.
  assertEquals(
    body.includes("# TYPE foodshare_http_request_duration_ms histogram"),
    true,
    "histogram TYPE line names the family without a suffix",
  );
  assertEquals(
    body.includes(`foodshare_http_request_duration_ms_bucket{handler="${handler}",le="100"} 1`),
    true,
    "first cumulative bucket",
  );
  assertEquals(
    body.includes(`foodshare_http_request_duration_ms_bucket{handler="${handler}",le="+Inf"} 2`),
    true,
    "+Inf bucket counts every recorded request",
  );
  assertEquals(
    body.includes(`foodshare_http_request_duration_ms_sum{handler="${handler}"} 302`),
    true,
    "sum carries total duration in ms",
  );
  assertEquals(
    body.includes(`foodshare_http_request_duration_ms_count{handler="${handler}"} 2`),
    true,
    "count carries request count",
  );

  // Error-ratio panel numerator/denominator families.
  assertEquals(
    body.includes(`foodshare_http_errors_total{handler="${handler}"} 1`),
    true,
    "error-ratio panel numerator family",
  );
  assertEquals(
    body.includes(`foodshare_http_requests_total{handler="${handler}"} 2`),
    true,
    "error-ratio panel denominator family",
  );

  // Heap gauge renders without any recorded traffic.
  assertEquals(body.includes("foodshare_memory_heap_used_bytes"), true);
});

Deno.test("renderMetricsBody emits the heap gauge on a cold isolate", () => {
  // No recordSLI call from this test: a fresh router must still export the
  // heap panel family (the truthful empty state for the SLI counters is the
  // omission of the http families, never a broken scrape).
  const body = renderMetricsBody({ handledRequestsCount: 1 });
  assertEquals(body.includes("foodshare_memory_heap_used_bytes"), true);
});
