import { assertEquals } from "@std/assert";
import { checkRowCountDeltas } from "../api-v1-alerts/lib/checks.ts";
import type { AlertThresholds } from "../api-v1-alerts/lib/types.ts";

// Mock service client for the two RPCs the row-count delta check reads
// (house pattern: hand-rolled mock, alerts-enrich-queue-depth.test.ts style).
// recent_deploy_windows returns deploy windows overlapping the detection
// window; row_count_snapshot_deltas returns one row per watched table with
// at least two samples in the window.
interface DeltaRow {
  table_name: string;
  current_count: number;
  previous_count: number;
  delta: number;
  current_captured_at: string;
  previous_captured_at: string;
}

function mockClient(opts: {
  windows?: unknown[];
  windowsError?: unknown;
  deltas?: DeltaRow[];
  deltasError?: unknown;
}) {
  return {
    rpc(name: string, _args?: Record<string, unknown>) {
      if (name === "recent_deploy_windows") {
        return Promise.resolve({
          data: opts.windows ?? [],
          error: opts.windowsError ?? null,
        });
      }
      if (name === "row_count_snapshot_deltas") {
        return Promise.resolve({
          data: opts.deltas ?? [],
          error: opts.deltasError ?? null,
        });
      }
      throw new Error(`unexpected rpc: ${name}`);
    },
  };
}

function deltaRow(
  table: string,
  previous: number,
  current: number,
): DeltaRow {
  return {
    table_name: table,
    current_count: current,
    previous_count: previous,
    delta: current - previous,
    current_captured_at: "2026-12-17T12:05:00Z",
    previous_captured_at: "2026-12-17T12:00:00Z",
  };
}

const baseThresholds: AlertThresholds = {
  errorRatePercent: 5,
  errorRateMinSamples: 1000,
  p95LatencyMs: 2000,
  failedLoginMultiplier: 10,
  connectionPoolPercent: 80,
  vaultFailuresPerHour: 5,
  enrichQueuePendingMax: 100,
  rowCountDeltaMax: 250,
  rowCountWindowMinutes: 15,
  aiBudgetWarnRatio: 0.8,
  aiBudgetCriticalRatio: 1.0,
  appealSlaTargetHours: 168,
  appealSlaCriticalAgeMultiplier: 2,
  cohortRetentionMinCohort: 5,
  cohortRetentionDropThreshold: 0.5,
};

// details is Record<string, unknown> on AlertCondition; the check contract
// pins the breached-row shape, so the test narrows through this helper.
interface BreachedRow {
  table_name: string;
  delta: number;
  previous_count: number;
  current_count: number;
}
function breachedOf(
  alert: { details?: Record<string, unknown> } | null,
): BreachedRow[] {
  return (alert?.details?.breached ?? []) as BreachedRow[];
}

Deno.test("row-count delta alerts above the threshold", async () => {
  const client = mockClient({
    deltas: [deltaRow("posts", 8341, 8700)],
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert?.type, "row_count_delta_anomaly");
  assertEquals(alert?.severity, "warning");
  assertEquals(alert?.value, 359);
  assertEquals(alert?.threshold, 250);
  assertEquals(alert?.details?.window_minutes, 15);
  assertEquals(breachedOf(alert)[0]?.table_name, "posts");
});

Deno.test("row-count delta escalates to critical at 5x the threshold", async () => {
  const client = mockClient({
    deltas: [deltaRow("posts", 100, 1500)],
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert?.severity, "critical");
  assertEquals(alert?.value, 1400);
});

Deno.test("row-count delta fires on mass drops too", async () => {
  const client = mockClient({
    deltas: [deltaRow("post_activity_logs", 96804, 96100)],
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert?.type, "row_count_delta_anomaly");
  assertEquals(alert?.value, 704);
  assertEquals(alert?.message?.includes("-704"), true);
});

Deno.test("row-count delta stays silent at or below the threshold", async () => {
  const atLimit = await checkRowCountDeltas(
    mockClient({ deltas: [deltaRow("posts", 1000, 1250)] }) as never,
    baseThresholds,
  );
  assertEquals(atLimit, null);
  const below = await checkRowCountDeltas(
    mockClient({ deltas: [deltaRow("posts", 1000, 1003)] }) as never,
    baseThresholds,
  );
  assertEquals(below, null);
  const noSamples = await checkRowCountDeltas(
    mockClient({ deltas: [] }) as never,
    baseThresholds,
  );
  assertEquals(noSamples, null);
});

Deno.test("row-count delta is suppressed by an overlapping deploy window", async () => {
  // A 10,000-row delta would page on its own; the deploy window makes it a
  // migration artifact instead (t_45aadfc3 acceptance: correlate with deploy
  // windows to avoid false positives).
  const client = mockClient({
    windows: [
      { started_at: "2026-12-17T11:58:00Z", ended_at: null, note: "deploy migrate stage" },
    ],
    deltas: [deltaRow("posts", 100, 10100)],
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert, null);
});

Deno.test("row-count delta fails open when the windows RPC errors", async () => {
  // The windows read is best-effort: an error must not crash the check, but
  // neither may it page on an uncorrelated delta — the deltas RPC result is
  // still evaluated, so only a genuine delta alert can fire.
  const client = mockClient({
    windowsError: { message: "boom" },
    deltas: [deltaRow("posts", 100, 120)],
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert, null);
});

Deno.test("row-count delta fails open when the deltas RPC errors", async () => {
  const client = mockClient({
    deltasError: { message: "PGRST202: function not found" },
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert, null);
});

Deno.test("row-count delta honors an overridden threshold", async () => {
  const client = mockClient({
    deltas: [deltaRow("posts", 1000, 1400)],
  });
  const alert = await checkRowCountDeltas(client as never, {
    ...baseThresholds,
    rowCountDeltaMax: 500,
  });
  assertEquals(alert, null);
});

Deno.test("row-count delta reports the worst table and lists every breach", async () => {
  const client = mockClient({
    deltas: [
      deltaRow("posts", 1000, 1300), // +300 breach
      deltaRow("profiles", 4707, 4709), // +2 quiet
      deltaRow("post_reports", 2, 900), // +898 worst
    ],
  });
  const alert = await checkRowCountDeltas(client as never, baseThresholds);
  assertEquals(alert?.value, 898);
  assertEquals(alert?.message?.includes("post_reports"), true);
  const breached = breachedOf(alert);
  assertEquals(breached.length, 2);
  assertEquals(
    breached.map((b) => b.table_name).sort(),
    ["post_reports", "posts"],
  );
});
