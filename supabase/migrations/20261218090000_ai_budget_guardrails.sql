-- LLM token budget guardrails (design doc t_ea237122 rev 2; builder card t_06350342).
--
-- Closes F1-F4 of the AI-surface security review: hard per-feature budgets,
-- an 80% alert lane, and graceful degradation past cap. Three tables + one
-- RPC, mirroring the estate's proven consume_image_upload_quota pattern
-- (20261101002000: SECURITY DEFINER, INSERT ... ON CONFLICT row-lock,
-- post-increment verdict).
--
-- Global-counter sentinel (review round 1, blocking 1): ai_budget_counters
-- rows are keyed (feature, bucket_date, subject). PK columns are implicitly
-- NOT NULL, so a nullable subject would make the global cap uninsertable;
-- the zero-UUID sentinel is the global row and consume_ai_budget maps
-- p_user NULL to it. An explicit NULL insert fails loudly (NOT NULL).
--
-- Also widens the metrics.alerts alert_type CHECK (closed 8-member set from
-- 20261216030000) with the ai_budget_high member the api-v1-alerts battery
-- now emits.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Alert-type vocabulary: add ai_budget_high (9 members).
-- ---------------------------------------------------------------------------

ALTER TABLE metrics.alerts DROP CONSTRAINT IF EXISTS metrics_alerts_alert_type_check;

ALTER TABLE metrics.alerts ADD CONSTRAINT metrics_alerts_alert_type_check
  CHECK (alert_type IN (
    'error_rate_high',
    'latency_high',
    'circuit_breaker_open',
    'login_spike',
    'vault_failures',
    'connection_pool_exhaustion',
    'service_unhealthy',
    'enrich_queue_pending_high',
    'ai_budget_high'
  ));

DO $$
DECLARE
  v_members integer;
BEGIN
  SELECT count(*) INTO v_members
  FROM pg_constraint
  WHERE conname = 'metrics_alerts_alert_type_check'
    AND contype = 'c';
  IF v_members <> 1 THEN
    RAISE EXCEPTION 'metrics_alerts_alert_type_check missing after widen';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Budget tables.
-- ---------------------------------------------------------------------------

-- Tunable initial budgets (operator-editable; seed below).
CREATE TABLE public.ai_budget_config (
  feature           text PRIMARY KEY,
  unit              text NOT NULL DEFAULT 'calls',   -- 'calls' | 'tokens'
  user_daily_limit  integer,                          -- NULL = no per-user cap
  global_daily_limit integer,                         -- NULL = no global cap
  enabled           boolean NOT NULL DEFAULT true
);

-- Atomic counters, one row per (feature, UTC day, subject); zero-UUID
-- sentinel = global row.
CREATE TABLE public.ai_budget_counters (
  feature     text NOT NULL,
  bucket_date date NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  subject     uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
              -- PK columns are implicitly NOT NULL in PostgreSQL, so "subject
              -- NULL = global" is not insertable; the zero-UUID sentinel is
              -- the global row. consume_ai_budget maps p_user NULL -> sentinel.
  used        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (feature, bucket_date, subject)
);

-- Append-only actuals for alerts/tuning (provider usage known only after
-- the call). user_id is nullable here — this table has no PK over it.
CREATE TABLE public.ai_usage_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feature    text NOT NULL,
  user_id    uuid,            -- NULL for service-driven calls
  post_id    bigint,
  provider   text, model text,
  amount     integer NOT NULL,   -- tokens, or 1 for call-unit features
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 3. The consume RPC — the sole budget path for edges and clients.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.consume_ai_budget(
  p_feature text,
  p_user uuid,
  p_amount integer DEFAULT 1
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_enabled boolean;
  v_user_limit integer;
  v_global_limit integer;
  v_global_used integer;
  v_user_used integer;
  v_ok boolean := true;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'consume_ai_budget: p_amount must be >= 0';
  END IF;

  SELECT enabled, user_daily_limit, global_daily_limit
    INTO v_enabled, v_user_limit, v_global_limit
    FROM public.ai_budget_config
   WHERE feature = p_feature;

  -- Unknown or disabled feature: no cap applies.
  IF NOT FOUND OR NOT v_enabled THEN
    RETURN true;
  END IF;

  -- Global row (zero-UUID sentinel). Post-increment verdict, one statement:
  -- the row lock serialises concurrent bursts against the cap.
  INSERT INTO public.ai_budget_counters (feature, bucket_date, subject, used)
  VALUES (p_feature, (now() AT TIME ZONE 'utc')::date,
          '00000000-0000-0000-0000-000000000000', p_amount)
  ON CONFLICT (feature, bucket_date, subject)
  DO UPDATE SET used = public.ai_budget_counters.used + EXCLUDED.used
  RETURNING used INTO v_global_used;

  IF v_global_limit IS NOT NULL AND v_global_used > v_global_limit THEN
    v_ok := false;
  END IF;

  -- Per-user row: only when a user is identified and the feature carries a
  -- user cap. p_user NULL maps to the sentinel, which is the global row
  -- already counted above — never a second increment.
  IF p_user IS NOT NULL AND v_user_limit IS NOT NULL THEN
    INSERT INTO public.ai_budget_counters (feature, bucket_date, subject, used)
    VALUES (p_feature, (now() AT TIME ZONE 'utc')::date, p_user, p_amount)
    ON CONFLICT (feature, bucket_date, subject)
    DO UPDATE SET used = public.ai_budget_counters.used + EXCLUDED.used
    RETURNING used INTO v_user_used;

    IF v_user_used > v_user_limit THEN
      v_ok := false;
    END IF;
  END IF;

  -- Ledger: allowed consumes only (a declined consume spent nothing).
  IF v_ok THEN
    INSERT INTO public.ai_usage_log (feature, user_id, amount)
    VALUES (p_feature, p_user, p_amount);
  END IF;

  RETURN v_ok;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_budget(text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ai_budget(text, uuid, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Seed the operator-tunable initial budgets (doc §3.1 table).
-- ---------------------------------------------------------------------------

INSERT INTO public.ai_budget_config (feature, unit, user_daily_limit, global_daily_limit, enabled)
VALUES
  ('chat',          'tokens', 20000,  300000,  true),
  ('cover_generate','calls',  5,      150,     true),
  ('cover_verify',  'calls',  3,      60,      true),
  ('enrich',        'calls',  NULL,   50,      true),
  ('classify',      'calls',  NULL,   10000,   true),
  ('translate',     'tokens', NULL,   NULL,    true),
  ('embed',         'tokens', 100000, 1000000, true),
  ('hf_inference',  'calls',  30,     300,     true)
ON CONFLICT (feature) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. RLS + grants.
-- ---------------------------------------------------------------------------

ALTER TABLE public.ai_budget_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_budget_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;

-- ai_budget_counters / ai_budget_config: service_role only — the RPC is the
-- sole client path; no policies means anon/authenticated read nothing.
REVOKE ALL ON TABLE public.ai_budget_config, public.ai_budget_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.ai_budget_config, public.ai_budget_counters TO service_role;

-- ai_usage_log: INSERT service_role (via GRANT — service_role is BYPASSRLS,
-- so an INSERT policy scoped to it would be redundant and violates the
-- estate's contract-drift rule), SELECT admin.
REVOKE ALL ON TABLE public.ai_usage_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.ai_usage_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.ai_usage_log_id_seq TO service_role;

CREATE POLICY ai_usage_log_select_admin ON public.ai_usage_log
  FOR SELECT TO authenticated USING (public.is_admin());

COMMIT;

NOTIFY pgrst, 'reload schema';