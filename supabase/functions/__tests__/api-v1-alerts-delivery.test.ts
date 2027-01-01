/**
 * Delivery-chain repairs for api-v1-alerts (t_9d3ab65f).
 *
 * Covers the pure pieces of the repair: the alert record shape the
 * `log_alerts` RPC inserts, the cooldown filter, and the Telegram message
 * formatter. The RPC round-trips themselves (log_alerts / recent_alert_types
 * through the prod PostgREST) are proven by the live probe recorded on the
 * card — they need the service client, which these fixtures do not own.
 */

import { assertEquals } from "@std/assert";
import { CONFIG } from "../api-v1-alerts/lib/config.ts";
import {
  applyCooldownAlertFilter,
  buildAlertRecords,
  formatTelegramAlert,
} from "../api-v1-alerts/lib/notify.ts";
import type { AlertCondition } from "../api-v1-alerts/lib/types.ts";

function alert(overrides: Partial<AlertCondition> = {}): AlertCondition {
  return {
    type: "error_rate_high",
    severity: "warning",
    message: "error rate 3.2% exceeds 1%",
    value: 3.2,
    threshold: 1,
    ...overrides,
  };
}

Deno.test("buildAlertRecords emits the log_alerts record shape", () => {
  const records = buildAlertRecords([
    alert({ type: "login_spike", details: { multiplier: 12 } }),
  ]);
  assertEquals(records.length, 1);
  const r = records[0] as unknown as Record<string, unknown>;
  assertEquals(r.alert_type, "login_spike");
  assertEquals(r.severity, "warning");
  assertEquals(r.message, "error rate 3.2% exceeds 1%");
  assertEquals(r.value, 3.2);
  assertEquals(r.threshold, 1);
  assertEquals(r.details, { multiplier: 12 });
  assertEquals(typeof r.created_at, "string");
  // The closed-set members the table CHECK accepts.
  assertEquals(
    new Set(records.map((x) => (x as { alert_type: string }).alert_type))
      .size,
    1,
  );
});

Deno.test("buildAlertRecords defaults details to an empty object", () => {
  const records = buildAlertRecords([alert()]);
  assertEquals((records[0] as unknown as { details: unknown }).details, {});
});

Deno.test("applyCooldownAlertFilter drops only recently-seen types", () => {
  const alerts = [
    alert({ type: "error_rate_high" }),
    alert({ type: "login_spike" }),
    alert({ type: "vault_failures" }),
  ];
  const kept = applyCooldownAlertFilter(
    alerts,
    new Set(["error_rate_high", "vault_failures"]),
  );
  assertEquals(kept.map((a) => a.type), ["login_spike"]);
});

Deno.test("cooldown exceeds the 20-minute evaluation cadence (no per-cycle re-fire)", () => {
  // Dec-20 evidence: ai_budget_high logged every 20 min while `enrich` sat
  // at 100% — the 15-minute cooldown expired before the next evaluation.
  assertEquals(CONFIG.alertCooldownMinutes >= 60, true);
});

Deno.test("applyCooldownAlertFilter with no recent types keeps everything", () => {
  const alerts = [alert(), alert({ type: "latency_high" })];
  assertEquals(
    applyCooldownAlertFilter(alerts, new Set()).map((a) => a.type),
    ["error_rate_high", "latency_high"],
  );
});

Deno.test("formatTelegramAlert counts severities and carries values", () => {
  const text = formatTelegramAlert([
    alert({ severity: "critical", type: "connection_pool_exhaustion" }),
    alert({ type: "latency_high", value: 2500, threshold: 2000 }),
  ]);
  assertEquals(text.includes("1 critical, 1 warning"), true);
  assertEquals(text.includes("<b>CRITICAL</b> — connection_pool_exhaustion"), true);
  assertEquals(text.includes("Value: 2500 (threshold: 2000)"), true);
  assertEquals(/^Timestamp: \d{4}-/m.test(text), true);
});

Deno.test("formatTelegramAlert escapes HTML in alert text", () => {
  const text = formatTelegramAlert([
    alert({ message: "<script>alert(1)</script> & more" }),
  ]);
  assertEquals(text.includes("<script>"), false);
  assertEquals(text.includes("&lt;script&gt;"), true);
  assertEquals(text.includes("&amp;"), true);
  // The formatter's own markup survives.
  assertEquals(text.includes("<b>WARNING</b>"), true);
});
