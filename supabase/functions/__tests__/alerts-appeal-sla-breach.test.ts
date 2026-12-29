/**
 * Appeal SLA breach alert — the REAL check path (t_04a05c5d).
 *
 * Acceptance: a synthetic overdue appeal fires the breach alert through the
 * real handler (service auth -> handleCheckAlerts -> all checks in
 * parallel), not a direct check-function call. The supabase client is the
 * production singleton fed by env; the PostgREST wire is mocked at
 * globalThis.fetch: /rest/v1/appeals answers with the synthetic queue, and
 * every other rpc/table read 404s so the other checks fail open (house
 * pattern — a monitor that pages on its own outage is worse than no
 * monitor). The alert object is asserted in its own output shape
 * (type/severity/value/threshold/details) from the handler's response body.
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

function hoursAgoIso(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString();
}

/** Mock the PostgREST wire: only the appeals table answers with rows. */
function mockPostgrest(appealsRows: unknown[], appealsStatus = 200) {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname.endsWith("/rest/v1/appeals")) {
      if (appealsStatus !== 200) {
        return new Response(JSON.stringify({ message: "mock read failure" }), {
          status: appealsStatus,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json(appealsRows);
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
  appealsRows: unknown[],
  appealsStatus = 200,
): Promise<CheckRunResult> {
  resetSupabaseClient();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockPostgrest(
    appealsRows,
    appealsStatus,
  ) as typeof fetch;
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
      ctx: { requestId: "test-appeal-sla" },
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

Deno.test("appeal SLA: overdue appeal pages through the real check path", async () => {
  // 200h pending (warning band: > 168h target, <= 336h) + one fresh appeal.
  const result = await runCheckRun([
    { created_at: hoursAgoIso(200) },
    { created_at: hoursAgoIso(40) },
  ]);
  const slaAlerts = result.alerts.filter((a) => a.type === "appeal_sla_breach");
  assertEquals(slaAlerts.length, 1);
  const alert = slaAlerts[0];
  assertEquals(alert.severity, "warning");
  assertEquals(alert.value, 200);
  assertEquals(alert.threshold, 168);
  assertEquals((alert.details as Record<string, unknown>).breach_count, 1);
  assertEquals((alert.details as Record<string, unknown>).pending_total, 2);
});

Deno.test("appeal SLA: past the critical multiplier the alert is critical", async () => {
  // 400h > 2x the 168h target -> critical aging band.
  const result = await runCheckRun([{ created_at: hoursAgoIso(400) }]);
  const slaAlerts = result.alerts.filter((a) => a.type === "appeal_sla_breach");
  assertEquals(slaAlerts.length, 1);
  assertEquals(slaAlerts[0].severity, "critical");
  assertEquals(slaAlerts[0].value, 400);
});

Deno.test("appeal SLA: healthy queue stays silent", async () => {
  // Every other check fails open on the mock's 404s, so the only possible
  // source of alerts is the appeal check — it must stay silent under target.
  const result = await runCheckRun([{ created_at: hoursAgoIso(100) }]);
  assertEquals(result.alerts_triggered, 0);
});

Deno.test("appeal SLA: a broken queue read fails open", async () => {
  const result = await runCheckRun([], 500);
  assertEquals(result.alerts_triggered, 0);
});
