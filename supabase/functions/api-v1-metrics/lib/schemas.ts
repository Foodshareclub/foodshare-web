/**
 * Metrics Schemas
 *
 * Extracted from `api-v1-metrics/index.ts` — no changes.
 */

import { z } from "zod";

export const metricsQuerySchema = z.object({
  format: z.enum(["json", "prometheus"]).optional(),
});

export const eventSchema = z.object({
  eventType: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  timestamp: z.iso.datetime().optional(),
});

export const batchEventsSchema = z.object({
  events: z.array(eventSchema).max(50),
});

// Typed product-analytics pipeline (t_49785177). The zod layer checks shape
// only; the typed registry (lib/event-registry.ts) is the content gate —
// closed event-type set, per-type allow-list, PII deny-list, size caps.
export const productEventSchema = z.object({
  eventType: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const productBatchEventsSchema = z.object({
  events: z.array(productEventSchema).max(50),
});

export type MetricsQuery = z.infer<typeof metricsQuerySchema>;
export type EventRequest = z.infer<typeof eventSchema>;
export type BatchEventsRequest = z.infer<typeof batchEventsSchema>;
export type ProductEventRequest = z.infer<typeof productEventSchema>;
export type ProductBatchEventRequest = z.infer<typeof productBatchEventsSchema>;
