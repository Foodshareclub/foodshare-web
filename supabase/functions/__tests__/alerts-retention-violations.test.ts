import { assertEquals } from "@std/assert";
import { checkRetentionViolations } from "../api-v1-alerts/lib/checks.ts";

// Retention violation check contract (t_17596f22): the check reads
// public.retention_violations() (one row per breaching table), pages on any
// non-empty result, and fails open when the RPC is unavailable. House
// pattern: hand-rolled mock, alerts-row-count-delta.test.ts style.
interface ViolationRow {
  table_name: string;
  overdue_rows: number;
  window_days: number;
}

function mockClient(opts: {
  violations?: ViolationRow[];
  violationsError?: unknown;
}) {
  return {
    rpc(name: string, _args?: Record<string, unknown>) {
      if (name === "retention_violations") {
        return Promise.resolve({
          data: opts.violations ?? [],
          error: opts.violationsError ?? null,
        });
      }
      throw new Error(`unexpected rpc: ${name}`);
    },
  };
}

// details is Record<string, unknown> on AlertCondition; the check contract
// pins the violation-row shape, so the test narrows through this helper.
function violationsOf(alert: { details?: Record<string, unknown> } | null) {
  return (alert?.details?.violations ?? []) as ViolationRow[];
}

Deno.test("retention check alerts on violating tables", async () => {
  const client = mockClient({
    violations: [
      { table_name: "public.post_views", overdue_rows: 120, window_days: 97 },
      { table_name: "public.forum_drafts", overdue_rows: 5, window_days: 37 },
    ],
  });
  const alert = await checkRetentionViolations(client as never);
  assertEquals(alert?.type, "retention_violation");
  assertEquals(alert?.severity, "warning");
  assertEquals(alert?.value, 125);
  assertEquals(alert?.threshold, 0);
  assertEquals(alert?.message?.includes("public.post_views"), true);
  assertEquals(alert?.message?.includes("2 table(s)"), true);
  const rows = violationsOf(alert);
  assertEquals(rows.length, 2);
  assertEquals(rows[0]?.table_name, "public.post_views");
  assertEquals(rows[1]?.overdue_rows, 5);
});

Deno.test("retention check stays silent when the schedule is healthy", async () => {
  const empty = await checkRetentionViolations(
    mockClient({ violations: [] }) as never,
  );
  assertEquals(empty, null);
});

Deno.test("retention check fails open when the RPC is unavailable", async () => {
  // Migration not applied yet, or the read broke: no alert (house pattern —
  // a monitor that pages on its own outage is worse than no monitor).
  const err = await checkRetentionViolations(
    mockClient({ violationsError: { message: "function not found" } }) as never,
  );
  assertEquals(err, null);
  const thrown = await checkRetentionViolations({
    rpc() {
      throw new Error("client exploded");
    },
  } as never);
  assertEquals(thrown, null);
});

Deno.test("retention check coerces string numerics from PostgREST", async () => {
  const client = mockClient({
    violations: [
      {
        table_name: "public.email_queue",
        overdue_rows: "42" as unknown as number,
        window_days: "37" as unknown as number,
      },
    ],
  });
  const alert = await checkRetentionViolations(client as never);
  assertEquals(alert?.value, 42);
  assertEquals(violationsOf(alert)[0]?.overdue_rows, 42);
});
