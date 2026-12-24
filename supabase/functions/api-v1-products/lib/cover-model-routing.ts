import { EnrichCloudBudgetExhausted } from "../../_shared/ai-budget.ts";
/**
 * Cost-aware cover-generation routing (t_a6bb6496): cheapest viable tier
 * first, escalate on miss, record every attempt's cost, and guard the total
 * with a monthly budget that fails closed into the free tiers.
 *
 * Ladder (cheapest first):
 *   0. Hugging Face `black-forest-labs/FLUX.1-schnell` via fal —
 *      $0.003 per image at the 768x768 output size (fal.ai published rate,
 *      observed 2026-12-18; images round up to the nearest megapixel).
 *   1. Z.ai `glm-image` — $0.015 per image (docs.z.ai published rate,
 *      observed 2026-12-18). This is the pinned, eval-blessed model: the
 *      golden-set harness (`__tests__/cover-generation-eval.test.ts`,
 *      t_8cf8287e) gates its prompt path in CI, so escalation lands on the
 *      tier whose quality is regression-protected.
 *
 * A "miss" is anything the runtime can observe: provider rejection, timeout,
 * missing credentials, a non-image payload, or bytes that fail magic-byte
 * validation. The eval harness itself is an offline CI gate, not a runtime
 * signal; its role here is to keep the escalation tier's prompt path honest.
 *
 * Budget guard: `check_ai_generation_budget` (SECURITY DEFINER RPC) compares
 * month-to-date ledger spend against `AI_COVER_MONTHLY_BUDGET_USD` (default
 * 20). When the cap is reached — or the check itself cannot run — the router
 * refuses paid generation. On the default `createListingCover` wiring that
 * error falls through to the existing free ladder (curated catalog, then the
 * deterministic title card), so a cover still lands and no spend is burned.
 * Override call sites (queue tier, backfill, repair) propagate the error
 * loudly instead of flooring, matching their existing failure semantics.
 *
 * Cost ledger: every attempt writes one `ai_generation_costs` row (success,
 * failure, or budget refusal) via `record_ai_generation_cost`. Ledger writes
 * are best-effort — a logging failure must never fail a cover. `context_hash`
 * is the same SHA-256 the provenance records, so spend joins to
 * `posts.metadata.cover`.
 */
import { ServiceUnavailableError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { rasterType, sha256Hex } from "../../_shared/cover-floor.ts";
import { generateCoverImage } from "../../_shared/generate-cover-image.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import type { CoverInput } from "./listing-cover.ts";
import { coverSearchContext } from "./listing-cover-search.ts";
import {
  COVER_GENERATION_MODEL,
  type GeneratedCover,
  generateListingCover,
} from "./listing-cover-generation.ts";

/** Published per-image rates, observed 2026-12-18 (fal.ai; docs.z.ai). */
export const FLUX_SCHNELL_COST_USD = 0.003;
export const GLM_IMAGE_COST_USD = 0.015;

/** Default monthly spend cap; override with AI_COVER_MONTHLY_BUDGET_USD. */
export const DEFAULT_MONTHLY_BUDGET_USD = 20;

export function monthlyBudgetUsd(): number {
  const raw = Deno.env.get("AI_COVER_MONTHLY_BUDGET_USD");
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MONTHLY_BUDGET_USD;
}

export interface CoverRoutingOptions {
  beforeCloudRequest?: () => Promise<void>;
  /** Post id when the caller knows it; the create path generates pre-insert. */
  listingId?: number;
  /** Passed through to the escalation tier (Z.ai async task mode). */
  background?: boolean;
  timeoutMs?: number;
  monthlyBudgetUsd?: number;
  /** Injection seams (tests); production uses the real tiers. */
  supabase?: ReturnType<typeof getSupabaseClient>;
  generateCheap?: (input: CoverInput) => Promise<GeneratedCover>;
  generateEscalated?: (input: CoverInput) => Promise<GeneratedCover>;
}

type RoutingClient = NonNullable<CoverRoutingOptions["supabase"]>;

interface CostEntry {
  provider: "huggingface" | "zai";
  model: string;
  tier: 0 | 1;
  outcome: "succeeded" | "failed" | "budget_exceeded";
  estimatedCostUsd: number;
}

async function recordCost(
  client: RoutingClient,
  entry: CostEntry,
  options: CoverRoutingOptions,
  contextHash: string,
): Promise<void> {
  try {
    const { error } = await client.rpc("record_ai_generation_cost", {
      p_listing_id: options.listingId ?? null,
      p_provider: entry.provider,
      p_model: entry.model,
      p_tier: entry.tier,
      p_outcome: entry.outcome,
      p_estimated_cost_usd: entry.estimatedCostUsd,
      p_context_hash: contextHash,
    });
    if (error) logger.warn("Cover cost ledger write failed", { error: error.message });
  } catch (error) {
    // Best-effort: never let accounting fail a cover.
    logger.warn("Cover cost ledger write threw", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Route one cover generation through the cheapest tier first. Returns the
 * winning tier's `GeneratedCover`; throws `ServiceUnavailableError` when the
 * budget guard refuses (callers without dependency overrides floor to the
 * free tiers) or when every tier misses.
 */
export async function routeCoverGeneration(
  input: CoverInput,
  options: CoverRoutingOptions = {},
): Promise<GeneratedCover> {
  const client = options.supabase ?? getSupabaseClient();
  const budget = options.monthlyBudgetUsd ?? monthlyBudgetUsd();
  const contextHash = await sha256Hex(new TextEncoder().encode(coverSearchContext(input)));
  const generateCheap = options.generateCheap ?? (async (coverInput: CoverInput) => {
    const bytes = await generateCoverImage({
      title: coverInput.title,
      description: coverInput.description ?? "",
      postType: coverInput.postType,
      images: coverInput.images,
    }, { beforeCloudRequest: options.beforeCloudRequest });
    return { bytes, provider: "huggingface" as const, model: "black-forest-labs/FLUX.1-schnell" };
  });

  let budgetOk = false;
  try {
    const { data, error } = await client.rpc("check_ai_generation_budget", {
      p_monthly_limit_usd: budget,
    });
    budgetOk = !error && data === true;
    if (error) logger.warn("Cover budget check failed; failing closed", { error: error.message });
  } catch (error) {
    logger.warn("Cover budget check threw; failing closed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!budgetOk) {
    await recordCost(
      client,
      {
        provider: "zai",
        model: COVER_GENERATION_MODEL,
        tier: 1,
        outcome: "budget_exceeded",
        estimatedCostUsd: 0,
      },
      options,
      contextHash,
    );
    throw new ServiceUnavailableError("Cover generation budget exceeded", 30_000);
  }

  // Tier 0 — cheapest. Any observable miss escalates. recordAndReturn has
  // already written the failed ledger row by the time the error lands here.
  try {
    return await recordAndReturn(
      client,
      options,
      contextHash,
      {
        provider: "huggingface",
        model: "black-forest-labs/FLUX.1-schnell",
        tier: 0,
        estimatedCostUsd: FLUX_SCHNELL_COST_USD,
      },
      () => generateCheap(input),
    );
  } catch (error) {
    if (error instanceof EnrichCloudBudgetExhausted) throw error;
    logger.warn("Cheap cover tier missed; escalating", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // Tier 1 — escalation on the eval-blessed pinned model. The escalation
  // seam keeps the pinned generator's own signature; background/timeout are
  // forwarded so async-task callers (queue tier, batch scripts) keep their
  // existing semantics.
  const escalate = options.generateEscalated ??
    ((coverInput: CoverInput) =>
      generateListingCover(coverInput, {
        beforeCloudRequest: options.beforeCloudRequest,
        background: options.background,
        timeoutMs: options.timeoutMs,
      }));
  return await recordAndReturn(
    client,
    options,
    contextHash,
    {
      provider: "zai",
      model: COVER_GENERATION_MODEL,
      tier: 1,
      estimatedCostUsd: GLM_IMAGE_COST_USD,
    },
    () => escalate(input),
  );
}

async function recordAndReturn(
  client: RoutingClient,
  options: CoverRoutingOptions,
  contextHash: string,
  entry: Omit<CostEntry, "outcome">,
  run: () => Promise<GeneratedCover>,
): Promise<GeneratedCover> {
  try {
    const generated = await run();
    // Magic-byte validation is the router's contract, not a tier's: bytes
    // that are not a supported raster are a miss, not a cover. URL-shaped
    // results are validated by their own tier and downstream download.
    if ("bytes" in generated) rasterType(generated.bytes);
    await recordCost(client, { ...entry, outcome: "succeeded" }, options, contextHash);
    return generated;
  } catch (error) {
    if (error instanceof EnrichCloudBudgetExhausted) throw error;
    await recordCost(client, { ...entry, outcome: "failed" }, options, contextHash);
    throw error;
  }
}
