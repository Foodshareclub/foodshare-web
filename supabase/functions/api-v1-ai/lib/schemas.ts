/**
 * AI Schemas
 *
 * Extracted from `api-v1-ai/index.ts` — no changes.
 */

import { z } from "zod";

// Design doc t_06350342 §3.2-1: total char cap on chat messages and HF
// inference inputs (was: unbounded payload sizes on an uncapped spend path).
const MAX_TOTAL_CHARS = 16_384;

function totalChars(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.reduce((sum, v) => sum + totalChars(v), 0);
  if (value !== null && typeof value === "object") return JSON.stringify(value).length;
  return 0;
}

const totalCharsCap = (label: string) => (val: unknown, ctx: z.RefinementCtx) => {
  const total = totalChars(val);
  if (total > MAX_TOTAL_CHARS) {
    ctx.addIssue({
      code: "custom",
      message: `${label} exceed ${MAX_TOTAL_CHARS} total characters (got ${total})`,
      path: [],
    });
  }
};

export const postBodySchema = z
  .object({
    // Chat fields
    messages: z
      .array(z.record(z.string(), z.unknown()))
      .max(100)
      .superRefine(totalCharsCap("messages"))
      .optional(),
    model: z.string().optional(),
    temperature: z.number().optional(),
    // The 2048 completion ceiling is applied as a CLAMP at the handler
    // boundary (§5.2: "maxTokens: 999999 is clamped") — the schema keeps
    // type/integration validation; over-ceiling values are capped, not
    // rejected.
    maxTokens: z.number().int().min(1).optional(),
    // Embeddings fields
    input: z.union([z.string(), z.array(z.string()).max(100)]).superRefine(totalCharsCap("input"))
      .optional(),
    // HF inference fields
    inputs: z.union([z.string(), z.array(z.string()).max(100)]).superRefine(totalCharsCap("inputs"))
      .optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    imageUrl: z.string().optional(),
    imageData: z.unknown().optional(),
    question: z.string().optional(),
    context: z.string().optional(),
    // imageSearch fields (SERP crawl, service-auth only)
    name: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    post_type: z.enum(["fridge", "foodbank"]).optional(),
    max_results: z.number().int().positive().optional(),
    // imageVerify fields (vision gate, service-auth pipeline stage). Without
    // these the POST schema strips them and the dispatch reads empty strings.
    image_url: z.string().optional(),
    listing_name: z.string().optional(),
    listing_address: z.string().optional(),
    // imageVerify provenance fields (close criterion (b)): the gate is
    // fail-closed on the tie to THIS listing, so the route must carry where
    // the candidate came from and the location's own presence.
    source_url: z.string().optional(),
    source_domain: z.string().optional(),
    listing_website: z.string().optional(),
    host_company: z.string().optional(),
    own_presence_urls: z.array(z.string()).max(20).optional(),
    listing_lat: z.number().optional(),
    listing_lng: z.number().optional(),
    // enrichListing field (backfill orchestrator dispatch, service-auth only)
    post_id: z.number().int().optional(),
  })
  .optional();

export type PostBody = z.infer<typeof postBodySchema>;
