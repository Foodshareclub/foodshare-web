/**
 * Cohort retention drop alert — the REAL check path (t_4c54a967).
 *
 * Acceptance: a synthetic retention drop fires the alert through the real
 * handler (service auth -> handleCheckAlerts -> all checks in parallel), not
 * a direct check-function call. The supabase client is the production
 * singleton fed by env; the PostgREST wire is mocked at globalThis.fetch:
 * /rest/v1/rpc/cohort_retention_drop_state answers with the synthetic state
 * row, and every other rpc/table read 404s so the other checks fail open
 * (house pattern — a monitor that pages on its own outage is worse than no
 * monitor). PostgREST returns numerics as strings, which the mock mirrors —
 * the check must convert before comparing. The alert object is asserted in
 * its own output shape (type/severity/value/threshold/details) from the
 * handler's response body.
 */

import { assertEquals } from "@std/assert";
import { resetSupabaseClient } from "../_shared/supabase.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { createRouteHandlers } from "../api-v1-alerts/lib/handlers.ts";

const healthCheck =
  (() => Promise.resolve(new Response("healthy", { status: 200 }))) as unknown as Parameters<
    typeof createRouteHandlers
  >[0];

const { handlePost } = createRouteHandlers(healthCheck);

const CRON_SECRET = "***";

/** Mock the PostgREST wire: only the retention-state RPC answers with rows. */
function mockPostgrest(rows: unknown[], rpcStatus = 200) {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname.endsWith("/rest/v1/rpc/cohort_retention_drop_state")) {
      if (rpcStatus !== 200) {
        return new Response(JSON.stringify({ message: "mock read failure" }), {
          status: rpcStatus,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json(rows);
    }
    return new Response(
      JSON.stringify({ message: `mock: ${url.pathname} not found` }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  };
}

interface CheckRunResult {
  alerts_triggered: number;
  alerts: Record<string, unknown>[];
}

async function runCheckRun(
  rows: unknown[],
  rpcStatus = 200,
): Promise<CheckRunResult> {
  resetSupabaseClient();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockPostgrest(rows, rpcStatus) as typeof fetch;
  try {
    Deno.env.set("SUPABASE_URL", "http://127.0.0.1:54321");
    Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
    Deno.env.set("CRON_SECRET", CRON_SECRET);
    const request = new Request("https://api.example.test/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-cron-secret": CRON_SECRET,
      },
      body: JSON.stringify({ force: true }),
    });
    const response = await handlePost({
      request,
      corsHeaders: {},
      ctx: { requestId: "test-cohort-retention" },
      body: { force: true },
    } as unknown as HandlerContext);
    assertEquals(response.status, 200);
    const payload = await response.json();
    return payload.data as CheckRunResult;
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
}

/** A state row shaped like the RPC output (numerics as PostgREST strings). */
function stateRow(overrides: Record<string, unknown> = {}) {
  return {
    cohort_week: "2026-12-07",
    signups: "12",
    first_claims: "3",
    first_claim_rate: "0.25",
    baseline_rate: "0.5",
    baseline_weeks: "4",
    min_cohort: "5",
    ...overrides,
  };
}

Deno.test("cohort retention: a drop past the threshold pages through the real check path", async () => {
  // rate 0.20 < floor 0.25 (baseline 0.50 x (1 - 0.50)), and >= floor/2
  // -> warning band.
  const result = await runCheckRun([stateRow({ first_claim_rate: "0.2" })]);
  const retentionAlerts = result.alerts.filter((a) => a.type === "cohort_retention_drop");
  assertEquals(retentionAlerts.length, 1);
  const alert = retentionAlerts[0];
  assertEquals(alert.severity, "warning");
  assertEquals(alert.value, 0.2);
  assertEquals(alert.threshold, 0.25);
  const details = alert.details as Record<string, unknown>;
  assertEquals(details.cohort_week, "2026-12-07");
  assertEquals(details.signups, 12);
  assertEquals(details.baseline_rate, 0.5);
  assertEquals(details.baseline_weeks, 4);
  assertEquals(details.drop_threshold, 0.5);
  assertEquals(details.min_cohort, 5);
});

Deno.test("cohort retention: a collapse past half the floor is critical", async () => {
  // rate 0.10 < floor/2 (0.125) -> critical band.
  const result = await runCheckRun([stateRow({ first_claim_rate: "0.1" })]);
  const retentionAlerts = result.alerts.filter((a) => a.type === "cohort_retention_drop");
  assertEquals(retentionAlerts.length, 1);
  assertEquals(retentionAlerts[0].severity, "critical");
});

Deno.test("cohort retention: a healthy week stays silent", async () => {
  // Every other check fails open on the mock's 404s, so the only possible
  // source of alerts is the retention check — it must stay silent above the
  // floor (0.45 >= 0.25).
  const result = await runCheckRun([stateRow({ first_claim_rate: "0.45" })]);
  assertEquals(result.alerts_triggered, 0);
});

Deno.test("cohort retention: not-evaluable state (zero rows) stays silent", async () => {
  const result = await runCheckRun([]);
  assertEquals(result.alerts_triggered, 0);
});

Deno.test("cohort retention: a broken state read fails open", async () => {
  const result = await runCheckRun([stateRow()], 500);
  assertEquals(result.alerts_triggered, 0);
});
