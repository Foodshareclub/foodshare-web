import { assertEquals, assertStringIncludes } from "@std/assert";
import { checkRetentionEnforcerHealth } from "../api-v1-alerts/lib/checks.ts";

function enforcerClient(
  response: { data?: unknown; error?: { message: string } | null },
) {
  return {
    rpc(name: string) {
      assertEquals(name, "retention_enforcer_health");
      return Promise.resolve(response);
    },
  } as never;
}

const FAILING_ROW = {
  jobid: 235,
  jobname: "log-retention-30-days",
  schedule: "2,17,32,47 * * * *",
  last_run_at: "2026-12-28T09:47:00.055Z",
  consecutive_failures: 27,
  reason: "failing",
  last_error: "ERROR:  canceling statement due to statement timeout",
};

const OVERDUE_ROW = {
  jobid: 224,
  jobname: "retention-schedule-enforcement",
  schedule: "0 4 * * *",
  last_run_at: "2026-12-26T04:00:00.000Z",
  consecutive_failures: 0,
  reason: "overdue",
  last_error: null,
};

Deno.test("retention enforcer health: failing + overdue rows map to one alert", async () => {
  const alert = await checkRetentionEnforcerHealth(
    enforcerClient({ data: [FAILING_ROW, OVERDUE_ROW] }),
  );

  assertEquals(alert?.type, "retention_enforcer_unhealthy");
  assertEquals(alert?.severity, "warning");
  assertStringIncludes(alert!.message, "log-retention-30-days");
  assertStringIncludes(alert!.message, "retention-schedule-enforcement");
  assertStringIncludes(alert!.message, "27 consecutive");
  // value is the worst consecutive-failure count across the rows
  assertEquals(alert?.value, 27);
  const enforcers = (alert?.details as { enforcers: unknown[] }).enforcers;
  assertEquals(enforcers.length, 2);
});

Deno.test("retention enforcer health: healthy (empty result) alerts nothing", async () => {
  const alert = await checkRetentionEnforcerHealth(enforcerClient({ data: [] }));
  assertEquals(alert, null);
});

Deno.test("retention enforcer health: RPC error fails open", async () => {
  const alert = await checkRetentionEnforcerHealth(
    enforcerClient({ data: null, error: { message: "function does not exist" } }),
  );
  assertEquals(alert, null);
});

Deno.test("retention enforcer health: thrown RPC error fails open", async () => {
  const throwing = {
    rpc() {
      throw new Error("connection reset");
    },
  } as never;
  const alert = await checkRetentionEnforcerHealth(throwing);
  assertEquals(alert, null);
});

Deno.test("retention enforcer health: PostgREST string numerics coerce", async () => {
  const alert = await checkRetentionEnforcerHealth(
    enforcerClient({
      data: [{ ...FAILING_ROW, jobid: "235", consecutive_failures: "5" }],
    }),
  );
  assertEquals(alert?.value, 5);
  const enforcers = (alert?.details as { enforcers: Array<{ jobid: number }> }).enforcers;
  assertEquals(enforcers[0].jobid, 235);
});
