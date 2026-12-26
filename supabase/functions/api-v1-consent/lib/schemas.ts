/**
 * Consent Schemas
 *
 * Zod schemas + inferred types for the consent routes.
 */

import { z } from "../../_shared/schemas/common.ts";

/** Consent purposes — mirrors the app's ConsentType surface (GDPRExportService). */
export const PURPOSES = [
  "essential",
  "analytics",
  "marketing",
  "personalization",
  "locationTracking",
  "thirdPartySharing",
] as const;

export const purposesSchema = z
  .record(z.enum(PURPOSES), z.boolean())
  .refine((p) => Object.keys(p).length > 0, "at least one purpose required");

export const recordSchema = z.object({
  purposes: purposesSchema,
  policyVersion: z.string().min(1).max(64).optional(),
  source: z.enum(["web", "ios", "android", "api"]).optional(),
  visitorId: z.string().min(8).max(128).optional(),
});

export const withdrawSchema = z.object({
  visitorId: z.string().min(8).max(128).optional(),
  receiptId: z.string().min(8).max(128).optional(),
});

export const querySchema = z.object({
  visitorId: z.string().min(8).max(128).optional(),
});

/**
 * Union body for the single POST route: /record accepts RecordBody,
 * /withdraw accepts WithdrawBody. The path-suffix dispatch in index.ts
 * picks the handler; each handler re-validates with the exact schema.
 */
export const postBodySchema = z.union([recordSchema, withdrawSchema]);

export type RecordBody = z.infer<typeof recordSchema>;
export type WithdrawBody = z.infer<typeof withdrawSchema>;
