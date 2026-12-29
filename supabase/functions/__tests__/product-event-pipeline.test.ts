/**
 * Typed product-event pipeline (t_49785177).
 *
 * Proves the ingestion contract: the typed registry accepts conforming events
 * and rejects every violation class the DPA gate names (unknown type, denied
 * key, non-allow-listed key, non-scalar value, type mismatch, PII value
 * patterns, oversize payloads), the legacy funnel enforces the same content
 * rules before storing, and the typed handler fails loud (400) instead of
 * degrading. No test here touches a database: every rejection path returns or
 * throws before any write.
 */

import { assertEquals, assertRejects } from "@std/assert";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { ValidationError } from "../_shared/errors.ts";
import {
  PRODUCT_EVENT_SCHEMA_VERSION,
  PRODUCT_EVENT_TYPES,
  validateLegacyEventData,
  validateProductEvent,
} from "../api-v1-metrics/lib/event-registry.ts";
import { handleTrackProductEvent } from "../api-v1-metrics/lib/handlers/product-events.ts";
import { handleTrackEvent } from "../api-v1-metrics/lib/handlers/track-events.ts";

// ---------------------------------------------------------------------------
// Registry: the happy path
// ---------------------------------------------------------------------------

Deno.test("registry: a conforming event passes and is version-stamped server-side", () => {
  const result = validateProductEvent({
    eventType: "listing_view",
    data: { listing_id: 42, source: "feed" },
  });
  assertEquals(result.ok, true);
  assertEquals(result.event?.eventType, "listing_view");
  assertEquals(result.event?.schemaVersion, PRODUCT_EVENT_SCHEMA_VERSION);
  assertEquals(result.event?.eventData, { listing_id: 42, source: "feed" });
});

Deno.test("registry: every declared event type has a data spec", () => {
  for (const [name, spec] of Object.entries(PRODUCT_EVENT_TYPES)) {
    assertEquals(typeof spec.description, "string", name);
    assertEquals(typeof spec.data, "object", name);
  }
});

// ---------------------------------------------------------------------------
// Registry: rejection classes
// ---------------------------------------------------------------------------

Deno.test("registry: unknown event type is rejected", () => {
  const result = validateProductEvent({ eventType: "self_invented" });
  assertEquals(result.ok, false);
  assertEquals(result.reason, "unknown_event_type");
});

Deno.test("registry: key outside the per-type allow-list is rejected", () => {
  const result = validateProductEvent({
    eventType: "listing_view",
    data: { listing_id: 1, arbitrary_key: "x" },
  });
  assertEquals(result.ok, false);
  assertEquals(result.reason, "key_not_allowed:arbitrary_key");
});

Deno.test("registry: PII-denied keys are rejected (DPA retained identifiers)", () => {
  for (const key of ["user_id", "email", "ip_address", "telegram_id"]) {
    const result = validateProductEvent({
      eventType: "profile_view",
      data: { [key]: "whatever" },
    });
    assertEquals(result.ok, false, key);
    assertEquals(result.reason?.startsWith("denied_key:"), true, key);
  }
});

Deno.test("registry: non-scalar values are rejected", () => {
  const nested = validateProductEvent({
    eventType: "listing_view",
    data: { listing_id: { deep: true } },
  });
  assertEquals(nested.ok, false);
  assertEquals(nested.reason, "non_scalar_value:listing_id");

  const arrayed = validateProductEvent({
    eventType: "save",
    data: { listing_id: [1, 2] },
  });
  assertEquals(arrayed.ok, false);
});

Deno.test("registry: value type mismatch is rejected", () => {
  const result = validateProductEvent({
    eventType: "search",
    data: { result_count: "many" },
  });
  assertEquals(result.ok, false);
  assertEquals(result.reason, "value_type_mismatch:result_count");
});

Deno.test("registry: PII value patterns are rejected even under allowed keys", () => {
  const cases: [string, string, string][] = [
    ["listing_view", "source", "user@example.com"], // email
    ["listing_view", "source", "550e8400-e29b-41d4-a716-446655440000"], // uuid
    ["listing_view", "source", "192.168.1.1"], // ipv4
    ["category_browse", "category", "contact @nightfox42 now"], // telegram handle
  ];
  for (const [eventType, key, value] of cases) {
    const result = validateProductEvent({ eventType, data: { [key]: value } });
    assertEquals(result.ok, false, `${eventType}: ${value.slice(0, 12)}...`);
    assertEquals(result.reason?.startsWith("pii_value_pattern:"), true);
    // The reason must never echo the value itself.
    assertEquals(result.reason?.includes(value), false);
  }
});

Deno.test("registry: search events cannot carry the query string", () => {
  // `query` is a denied key, so the search payload cannot smuggle terms.
  const result = validateProductEvent({
    eventType: "search",
    data: { query: "secret terms", result_count: 3 },
  });
  assertEquals(result.ok, false);
  assertEquals(result.reason?.startsWith("denied_key:"), true);
});

Deno.test("registry: oversize payloads are rejected (F-5 storage-bloat vector)", () => {
  const manyKeys: Record<string, unknown> = {};
  for (let i = 0; i < 20; i += 1) manyKeys[`k${i}`] = i;
  const tooMany = validateProductEvent({
    eventType: "listing_view",
    data: manyKeys,
  });
  assertEquals(tooMany.ok, false);
  assertEquals(tooMany.reason, "too_many_event_data_keys");

  const longString = validateProductEvent({
    eventType: "category_browse",
    data: { category: "x".repeat(500) },
  });
  assertEquals(longString.ok, false);
  assertEquals(longString.reason, "string_too_long:category");
});

// ---------------------------------------------------------------------------
// Legacy funnel content rules (F-5 closure)
// ---------------------------------------------------------------------------

Deno.test("legacy: null/undefined data passes (optional)", () => {
  assertEquals(validateLegacyEventData(undefined).ok, true);
  assertEquals(validateLegacyEventData(null).ok, true);
});

Deno.test("legacy: conforming scalar data passes", () => {
  assertEquals(
    validateLegacyEventData({ listing_id: 7, source: "feed", depth: 3 }).ok,
    true,
  );
});

Deno.test("legacy: nested objects and arrays are rejected", () => {
  assertEquals(
    validateLegacyEventData({ payload: { nested: true } }).ok,
    false,
  );
  assertEquals(validateLegacyEventData({ items: [1, 2] }).ok, false);
});

Deno.test("legacy: denied keys and PII values are rejected", () => {
  assertEquals(
    validateLegacyEventData({ user_id: "u-1" }).reason,
    "denied_key:user_id",
  );
  // `source` is not a denied key, so this exercises the VALUE pattern lane.
  assertEquals(
    validateLegacyEventData({ source: "call me at 5551234567" }).reason,
    "pii_value_pattern:phone",
  );
});

// ---------------------------------------------------------------------------
// Handler enforcement
// ---------------------------------------------------------------------------

function productContext(body: unknown, userId: string | null = "user-1") {
  return {
    request: new Request("https://api.example.test/product-event", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    corsHeaders: {},
    userId,
    body,
    ctx: { requestId: "test-request" },
  } as unknown as HandlerContext<never>;
}

Deno.test("product handler: invalid event fails loud (400), never writes", async () => {
  await assertRejects(
    () => handleTrackProductEvent(productContext({ eventType: "self_invented", data: {} })),
    ValidationError,
  );
  await assertRejects(
    () =>
      handleTrackProductEvent(
        productContext({ eventType: "listing_view", data: { user_id: "u-1" } }),
      ),
    ValidationError,
  );
});

Deno.test("product handler: anonymous ingestion is rejected before validation", async () => {
  const response = await handleTrackProductEvent(
    productContext({ eventType: "listing_view" }, null),
  );
  assertEquals(response.status, 200);
  const payload = await response.json();
  assertEquals(payload.data.recorded, false);
  assertEquals(payload.data.reason, "auth_required");
});

function legacyContext(body: unknown, userId: string | null = "user-1") {
  return {
    request: new Request("https://api.example.test/event", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    corsHeaders: {},
    userId,
    body,
    ctx: { requestId: "test-request" },
    // Any RPC/insert attempt would throw here: rejection paths must not write.
    supabase: {
      rpc: () => {
        throw new Error("rpc must not be called on a rejected event");
      },
      from: () => {
        throw new Error("insert must not be called on a rejected event");
      },
    },
  } as unknown as HandlerContext<never>;
}

Deno.test("legacy handler: unknown eventType is rejected before any write", async () => {
  const response = await handleTrackEvent(
    legacyContext({ eventType: "self_invented", data: {} }),
  );
  const payload = await response.json();
  assertEquals(payload.data.tracked, false);
  assertEquals(payload.data.reason, "invalid_event_type");
});

Deno.test("legacy handler: event_data violating content rules is rejected", async () => {
  const response = await handleTrackEvent(
    legacyContext({ eventType: "search", data: { query: "secret terms" } }),
  );
  const payload = await response.json();
  assertEquals(payload.data.tracked, false);
  assertEquals(payload.data.reason, "event_data_rejected");
});
