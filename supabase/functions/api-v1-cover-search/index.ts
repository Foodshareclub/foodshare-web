/** Authenticated AI-assisted reference-image search and durable Supabase upload. */
import { createAPIHandler, ok } from "../_shared/api-handler.ts";
import { getSupabaseClient } from "../_shared/supabase.ts";
import { getSecretSync } from "../_shared/vault.ts";
import { coverSearchSchema, handleCoverSearch } from "./lib/handler.ts";
Deno.serve(createAPIHandler({
  service: "api-v1-cover-search",
  version: "1.0.0",
  requireAuth: true,
  csrf: true,
  rateLimit: { limit: 10, windowMs: 60_000, keyBy: "user" },
  routes: {
    POST: {
      schema: coverSearchSchema,
      handler: handleCoverSearch,
      requireAuth: true,
      idempotent: true,
    },
    GET: {
      requireAuth: false,
      handler: async (ctx) => {
        // §5 item 7 (design doc t_06350342): imageGeneration must be
        // truthful. The paid Z.AI tier is live wiring (createListingCover's
        // default generate dep), so it is reported from actual key presence
        // and reflects degradation when the alerts battery has flipped the
        // cover_generate budget-degrade flag (today's usage ≥ 100%).
        const generationWired = Boolean(getSecretSync("ZAI_API_KEY"));
        let budgetDegraded = false;
        try {
          const { data } = await getSupabaseClient()
            .from("feature_flags")
            .select("enabled")
            .eq("flag_key", "ai_budget_degraded_cover_generate")
            .maybeSingle();
          budgetDegraded = data?.enabled === true;
        } catch {
          // Flag unreadable — report the wiring truth, not a guess.
        }
        return ok({
          service: "api-v1-cover-search",
          status: "healthy",
          source: "wikimedia-commons",
          imageGeneration: generationWired && !budgetDegraded,
          aiConfigured: Boolean(getSecretSync("GROQ_API_KEY")),
        }, ctx);
      },
    },
  },
}));
