/**
 * Product Analytics Event Handlers (POST /product-event + /product-events)
 *
 * Typed pipeline (t_49785177): every event is validated against the typed
 * registry (lib/event-registry.ts) BEFORE it reaches the database — invalid
 * events fail loud with 400 instead of degrading, because this surface is
 * the versioned product-analytics contract (supabase/contracts/
 * product_events.v1.json), not the best-effort legacy funnel.
 *
 * Writes go through public.record_product_event with the service client:
 * metrics.product_events is RLS-on with no policies (same containment as
 * metrics.api_requests), so the caller-scoped client cannot write it. The
 * caller's identity is used for ingestion authz only and never stored —
 * the table has no user-identifier columns (DPA gate:
 * docs/ANALYTICS_PII_REVIEW_2026-12-17.md).
 */

import { type HandlerContext, ok } from "../../../_shared/api-handler.ts";
import { getContext } from "../../../_shared/context.ts";
import { DatabaseError, ValidationError } from "../../../_shared/errors.ts";
import { getSupabaseClient } from "../../../_shared/supabase.ts";
import { PRODUCT_EVENT_SCHEMA_VERSION, validateProductEvent } from "../event-registry.ts";
import type { ProductBatchEventRequest, ProductEventRequest } from "../schemas.ts";

interface ValidatedEvent {
  eventType: string;
  schemaVersion: number;
  eventData: Record<string, string | number | boolean>;
}

async function recordProductEvent(event: ValidatedEvent): Promise<void> {
  const supabase = getSupabaseClient();
  const context = getContext();
  const { error } = await supabase.rpc("record_product_event", {
    p_event_type: event.eventType,
    p_schema_version: event.schemaVersion,
    p_event_data: event.eventData,
    p_app_platform: context?.platform ?? "unknown",
    p_app_version: context?.appVersion ?? null,
    p_trace_id: context?.traceId ?? null,
  });
  if (error) {
    throw new DatabaseError("record_product_event failed", {
      reason: error.message,
      eventType: event.eventType,
    });
  }
}

export async function handleTrackProductEvent(
  ctx: HandlerContext<ProductEventRequest>,
): Promise<Response> {
  const { userId, body } = ctx;

  if (!userId) {
    return ok({ recorded: false, reason: "auth_required" }, ctx);
  }

  const result = validateProductEvent({
    eventType: body.eventType,
    data: body.data,
  });
  if (!result.ok || !result.event) {
    // Fail loud: a rejected event is a client contract violation, not a
    // best-effort drop. The reason is a stable code; the offending value is
    // never echoed (no PII in error paths).
    throw new ValidationError("Product event rejected by the typed registry", {
      reason: result.reason,
    });
  }

  await recordProductEvent(result.event);

  return ok(
    {
      recorded: true,
      eventType: result.event.eventType,
      schemaVersion: result.event.schemaVersion,
    },
    ctx,
  );
}

export async function handleTrackProductBatchEvents(
  ctx: HandlerContext<ProductBatchEventRequest>,
): Promise<Response> {
  const { userId, body } = ctx;

  if (!userId) {
    return ok({ recorded: 0, total: 0, reason: "auth_required" }, ctx);
  }

  // Validate ALL events before writing ANY (all-or-nothing batch: a batch
  // with one contract violation is rejected whole, so the dashboard never
  // sees a silently thinned corpus).
  const events: ValidatedEvent[] = [];
  for (const [index, candidate] of body.events.entries()) {
    const result = validateProductEvent({
      eventType: candidate.eventType,
      data: candidate.data,
    });
    if (!result.ok || !result.event) {
      throw new ValidationError("Product event batch rejected by the typed registry", {
        reason: result.reason,
        index,
        eventType: candidate.eventType,
      });
    }
    events.push(result.event);
  }

  for (const event of events) {
    await recordProductEvent(event);
  }

  return ok(
    {
      recorded: events.length,
      total: body.events.length,
      schemaVersion: PRODUCT_EVENT_SCHEMA_VERSION,
    },
    ctx,
  );
}
