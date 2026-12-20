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

  -- Reserve both counters atomically. A denied reservation rolls back both
  -- increments and leaves current usage available to the alerting system.
  BEGIN
    INSERT INTO public.ai_budget_counters (feature, bucket_date, subject, used)
    VALUES (p_feature, (now() AT TIME ZONE 'utc')::date,
            '00000000-0000-0000-0000-000000000000', p_amount)
    ON CONFLICT (feature, bucket_date, subject)
    DO UPDATE SET used = public.ai_budget_counters.used + EXCLUDED.used
    RETURNING used INTO v_global_used;

    IF v_global_limit IS NOT NULL AND v_global_used > v_global_limit THEN
      RAISE SQLSTATE 'FS001';
    END IF;

    IF p_user IS NOT NULL
        AND p_user <> '00000000-0000-0000-0000-000000000000'
        AND v_user_limit IS NOT NULL THEN
      INSERT INTO public.ai_budget_counters (feature, bucket_date, subject, used)
      VALUES (p_feature, (now() AT TIME ZONE 'utc')::date, p_user, p_amount)
      ON CONFLICT (feature, bucket_date, subject)
      DO UPDATE SET used = public.ai_budget_counters.used + EXCLUDED.used
      RETURNING used INTO v_user_used;

      IF v_user_used > v_user_limit THEN
        RAISE SQLSTATE 'FS001';
      END IF;
    END IF;

    INSERT INTO public.ai_usage_log (feature, user_id, amount)
    VALUES (p_feature, p_user, p_amount);
  EXCEPTION WHEN SQLSTATE 'FS001' THEN
    RETURN false;
  END;

  RETURN true;
END;
$$;

-- Serialize with a running reservation before reconciling today's counter
-- against the ledger. Keep every admitted call charged.
DO $$
DECLARE
  v_day date := (now() AT TIME ZONE 'utc')::date;
  v_global uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  PERFORM 1 FROM public.ai_budget_counters
  WHERE feature = 'enrich' AND bucket_date = v_day AND subject = v_global
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.ai_budget_counters
    SET used = (
      SELECT coalesce(sum(amount), 0)
      FROM public.ai_usage_log
      WHERE feature = 'enrich' AND user_id IS NULL AND provider IS NULL
        AND model IS NULL AND request_id IS NULL AND post_id IS NULL
        AND created_at >= (v_day::timestamp AT TIME ZONE 'utc')
        AND created_at < ((v_day + 1)::timestamp AT TIME ZONE 'utc')
    )
    WHERE feature = 'enrich' AND bucket_date = v_day AND subject = v_global;
  END IF;
END;
$$;

-- The registry becomes active when the analytics migration is applied. Run
-- its first sweep during rollout so alerts need not wait for the daily cron.
DO $$
DECLARE
  v_result jsonb := public.cleanup_analytics_pii();
BEGIN
  IF v_result->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Analytics retention sweep failed: %', v_result->'error';
  END IF;
END;
$$;
