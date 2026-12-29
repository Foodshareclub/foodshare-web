import { assertEquals } from "@std/assert";
import { checkEnrichQueueDepth } from "../api-v1-alerts/lib/checks.ts";
import type { AlertThresholds } from "../api-v1-alerts/lib/types.ts";

// Mock service client for listing_enrich_queue depth reads (house pattern:
// hand-rolled chained builder, claim-enrich-queue.test.ts style).
function mockClient(counts: Record<string, number>, failOn?: string) {
  return {
    from(table: string) {
      assertEquals(table, "listing_enrich_queue");
      return {
        select(_columns: string, _opts?: unknown) {
          return {
            eq(column: string, value: string) {
              assertEquals(column, "status");
              return {
                then(
                  resolve: (v: { count: number | null; error: unknown }) => void,
                ) {
                  if (value === failOn) {
                    resolve({ count: null, error: { message: "boom" } });
                  } else {
                    resolve({ count: counts[value] ?? 0, error: null });
                  }
                },
              };
            },
          };
        },
      };
    },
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
  aiBudgetWarnRatio: 0.8,
  aiBudgetCriticalRatio: 1.0,
  rowCountDeltaMax: 250,
  rowCountWindowMinutes: 15,
  appealSlaTargetHours: 168,
  appealSlaCriticalAgeMultiplier: 2,
  cohortRetentionMinCohort: 5,
  cohortRetentionDropThreshold: 0.5,
};

Deno.test("enrich queue depth alerts above the pending threshold", async () => {
  const client = mockClient({ pending: 150, processing: 5 });
  const alert = await checkEnrichQueueDepth(
    client as never,
    baseThresholds,
  );
  assertEquals(alert?.type, "enrich_queue_pending_high");
  assertEquals(alert?.severity, "warning");
  assertEquals(alert?.value, 150);
  assertEquals(alert?.threshold, 100);
  assertEquals(alert?.details?.processing, 5);
});

Deno.test("enrich queue depth escalates to critical at 5x the threshold", async () => {
  const client = mockClient({ pending: 600, processing: 0 });
  const alert = await checkEnrichQueueDepth(
    client as never,
    baseThresholds,
  );
  assertEquals(alert?.severity, "critical");
  assertEquals(alert?.value, 600);
});

Deno.test("enrich queue depth stays silent at or below the threshold", async () => {
  const atLimit = await checkEnrichQueueDepth(
    mockClient({ pending: 100, processing: 0 }) as never,
    baseThresholds,
  );
  assertEquals(atLimit, null);
  const below = await checkEnrichQueueDepth(
    mockClient({ pending: 3, processing: 1 }) as never,
    baseThresholds,
  );
  assertEquals(below, null);
});

Deno.test("enrich queue depth fails open on read error", async () => {
  const client = mockClient({ pending: 150 }, "pending");
  const alert = await checkEnrichQueueDepth(
    client as never,
    baseThresholds,
  );
  assertEquals(alert, null);
});

Deno.test("enrich queue depth honors an overridden threshold", async () => {
  const client = mockClient({ pending: 150, processing: 2 });
  const alert = await checkEnrichQueueDepth(client as never, {
    ...baseThresholds,
    enrichQueuePendingMax: 200,
  });
  assertEquals(alert, null);
});
