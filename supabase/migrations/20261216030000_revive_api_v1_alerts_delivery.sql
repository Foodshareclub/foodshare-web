-- Revive the api-v1-alerts delivery chain (t_9d3ab65f, follow-up of the
-- alert-quality review t_90781543 comment 4517). Three defects, one migration.
--
-- 1. metrics.alerts is unreachable from the edge functions through the prod
--    PostgREST: the prod .env pins PGRST_DB_SCHEMAS to
--    public,storage,graphql_public (the compose default also lists metrics —
--    the drift is in the env file), so both the alert-history write
--    (logAlerts) and the cooldown read (filterByAlertCooldowns) fail with
--    PGRST106 and the 15-minute cooldown goes fail-open — the regression
--    20261015000000 removed, re-broken by schema exposure. The .env fix is an
--    operator step (root podman restart; recorded on the card). The code path
--    moves behind public-schema SECURITY DEFINER RPCs instead: public is
--    exposed, so the chain no longer depends on the schema-exposure config at
--    all, and a future exposure drift cannot silently re-break the cooldown.
--
-- 2. The alert_type CHECK (20261015000000) holds the seven-member union the
--    code declared at the time; the AlertType union has since grown to eight
--    (enrich_queue_pending_high, the t_7aa958e6 enrich-queue check). A batch
--    insert containing that type fails the CHECK — and with one INSERT per
--    batch, one unrepresentable alert would take the whole batch down. The
--    constraint is the contract 20261015000000 itself states ("the two closed
--    sets the code already declares"), so it is widened to the set the code
--    actually declares.
--
-- 3. No 5-minute trigger for api-v1-alerts exists in version control: no
--    cron.schedule in any migration, no host crontab entry, no scheduled
--    workflow (review comment 4517 inventory). Schedule it with the internal
--    cron house pattern (20261215070000): pg_net POST to the function route
--    with the Bearer credential read from Vault, idempotent reschedule by
--    jobid (a name is not unique in pg_cron), then verify.

-- ── 1. Widen the alert_type closed set to the eight-member code union ──────
ALTER TABLE metrics.alerts DROP CONSTRAINT IF EXISTS metrics_alerts_alert_type_check;
ALTER TABLE metrics.alerts
  ADD CONSTRAINT metrics_alerts_alert_type_check
  CHECK (alert_type IN (
    'error_rate_high',
    'latency_high',
    'circuit_breaker_open',
    'login_spike',
    'vault_failures',
    'connection_pool_exhaustion',
    'service_unhealthy',
    'enrich_queue_pending_high'
  ));

-- ── 2. Service-role RPCs over metrics.alerts ────────────────────────────────
-- Both run as the migration owner (BYPASSRLS-owning) and touch metrics.alerts
-- directly: RLS stays on with no policies, the table stays service-role-only,
-- and anon/authenticated get no EXECUTE (revoked below; service_role is
-- granted explicitly, the 20260812200000 shape for sensitive functions).

CREATE OR REPLACE FUNCTION public.log_alerts(records jsonb)
RETURNS bigint[]
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  ids bigint[];
BEGIN
  -- One INSERT per call keeps the batch atomic: a record the CHECKs reject
  -- fails the whole call (the caller logs and continues), never a partial
  -- history. created_at comes from the record the code stamps; the coalesce
  -- only covers a caller that omits it.
  WITH ins AS (
    INSERT INTO metrics.alerts
      (alert_type, severity, message, value, threshold, details, created_at)
    SELECT
      r->>'alert_type',
      r->>'severity',
      r->>'message',
      (r->>'value')::numeric,
      (r->>'threshold')::numeric,
      COALESCE(r->'details', '{}'::jsonb),
      COALESCE((r->>'created_at')::timestamptz, now())
    FROM jsonb_array_elements(records) AS r
    RETURNING id
  )
  SELECT array_agg(id) INTO ids FROM ins;

  -- The returned ids are the audit trail: a caller can tie a notification to
  -- the exact history rows (cron.job_run_details records them for the cron
  -- path's function calls).
  RETURN COALESCE(ids, '{}'::bigint[]);
END;
$$;

COMMENT ON FUNCTION public.log_alerts(jsonb) IS
  'Service-role alert-history insert for api-v1-alerts (batch, atomic). Bypasses PostgREST schema exposure so the write survives PGRST_DB_SCHEMAS drift; t_9d3ab65f.';

CREATE OR REPLACE FUNCTION public.recent_alert_types(alert_types text[], since timestamptz)
RETURNS text[]
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(array_agg(DISTINCT a.alert_type), '{}'::text[])
  FROM metrics.alerts a
  WHERE a.alert_type = ANY(alert_types)
    AND a.created_at >= since;
$$;

COMMENT ON FUNCTION public.recent_alert_types(text[], timestamptz) IS
  'Service-role cooldown read for api-v1-alerts: distinct alert types seen since `since`. Bypasses PostgREST schema exposure so the 15-min cooldown cannot fail open on PGRST106; t_9d3ab65f.';

REVOKE EXECUTE ON FUNCTION public.log_alerts(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recent_alert_types(text[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_alerts(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.recent_alert_types(text[], timestamptz) TO service_role;

-- ── 3. The 5-minute trigger, in version control ─────────────────────────────
-- api-v1-alerts-check: POST / runs the seven checks with cooldowns applied
-- (force is false; a forced run is an operator action, not a tick). The Bearer
-- credential is the Vault SERVICE_ROLE_KEY row deploy.sh populates — the
-- 20261215070000 shape, because requireServiceAuth rejects caller-written
-- headers and an empty credential fails closed.
DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'api-v1-alerts-check' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;

SELECT cron.schedule('api-v1-alerts-check', '*/5 * * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-alerts/',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bear' || 'er ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'SERVICE_ROLE_KEY' LIMIT 1
      ), '')
    ),
    body := '{"force": false}'::jsonb,
    timeout_milliseconds := 30000
  ) AS request_id;
$$);

-- ── 4. Verify ───────────────────────────────────────────────────────────────
DO $$
DECLARE bad int;
BEGIN
  SELECT count(*) INTO bad
  FROM pg_constraint
  WHERE conrelid = 'metrics.alerts'::regclass
    AND conname = 'metrics_alerts_alert_type_check'
    AND pg_get_constraintdef(oid) LIKE '%enrich_queue_pending_high%';

  IF bad <> 1 THEN
    RAISE EXCEPTION 'metrics.alerts alert_type CHECK was not widened to eight members';
  END IF;

  SELECT count(*) INTO bad
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('log_alerts', 'recent_alert_types');

  IF bad <> 2 THEN
    RAISE EXCEPTION 'expected both alert RPCs, found %', bad;
  END IF;

  SELECT count(*) INTO bad
  FROM cron.job
  WHERE jobname = 'api-v1-alerts-check'
    AND command LIKE '%/functions/v1/api-v1-alerts/%'
    AND command LIKE '%SERVICE_ROLE_KEY%';

  IF bad <> 1 THEN
    RAISE EXCEPTION 'expected exactly one live api-v1-alerts-check row, found %', bad;
  END IF;
END $$;