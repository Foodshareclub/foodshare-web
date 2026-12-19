-- Cost-aware cover-generation routing ledger (t_a6bb6496).
--
-- The listing-cover ladder used to call one pinned model (Z.ai glm-image)
-- with no record of what a cover cost. This migration adds the ledger the
-- router writes to — one row per generation attempt, including attempts the
-- budget guard refused — and the two SECURITY DEFINER RPCs the edge functions
-- call: record the attempt, and check the month-to-date spend against the
-- configured cap before any paid call is made.
--
-- Service-only by construction: EXECUTE is granted to service_role alone, the
-- table carries no client policies, and every client grant is revoked, so no
-- user key can read the ledger or inflate it (a user could otherwise DoS the
-- budget by writing spend rows). service_role bypasses RLS per the oracle
-- catalog, so no policies are needed.
--
-- `listing_id` is nullable and deliberately has no foreign key: cover
-- generation runs before the post row exists on the create path, and the
-- durable join to `posts.metadata.cover` is `context_hash`.
--
-- The budget check is not atomic with the record (the quota RPC's
-- INSERT ... ON CONFLICT idiom exists for a per-user counter that races;
-- here the window only lets concurrent cover attempts overshoot the monthly
-- cap by at most one attempt each, at cents scale). Failing closed is the
-- safe direction: if the check RPC cannot run, the router skips paid
-- generation entirely and the existing free ladder (curated catalog, then
-- title card) still produces a cover.

BEGIN;

CREATE TABLE IF NOT EXISTS public.ai_generation_costs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  listing_id bigint,
  provider text NOT NULL CHECK (provider IN ('huggingface', 'zai')),
  model text NOT NULL,
  tier smallint NOT NULL CHECK (tier IN (0, 1)),
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'budget_exceeded')),
  estimated_cost_usd numeric(10, 4) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  context_hash text
);

CREATE INDEX IF NOT EXISTS ai_generation_costs_created_at_idx
  ON public.ai_generation_costs (created_at);

-- Backend-only ledger: no client role may read or write it directly.
REVOKE ALL ON public.ai_generation_costs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_generation_costs TO service_role;
ALTER TABLE public.ai_generation_costs ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.ai_generation_costs FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_ai_generation_cost(
  p_listing_id bigint,
  p_provider text,
  p_model text,
  p_tier smallint,
  p_outcome text,
  p_estimated_cost_usd numeric,
  p_context_hash text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  INSERT INTO public.ai_generation_costs
    (listing_id, provider, model, tier, outcome, estimated_cost_usd, context_hash)
  VALUES
    (p_listing_id, p_provider, p_model, p_tier, p_outcome, p_estimated_cost_usd, p_context_hash);
END;
$$;

-- Month-to-date spend strictly under the cap. A non-positive cap makes every
-- call false (paid generation off), which is the intended operator kill switch.
CREATE OR REPLACE FUNCTION public.check_ai_generation_budget(p_monthly_limit_usd numeric)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT coalesce(sum(estimated_cost_usd), 0) < p_monthly_limit_usd
  FROM public.ai_generation_costs
  WHERE created_at >= date_trunc('month', now());
$$;

REVOKE ALL ON FUNCTION public.record_ai_generation_cost(bigint, text, text, smallint, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_generation_cost(bigint, text, text, smallint, text, numeric, text) TO service_role;

REVOKE ALL ON FUNCTION public.check_ai_generation_budget(numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_ai_generation_budget(numeric) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';