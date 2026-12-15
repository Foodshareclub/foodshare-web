-- Authenticate the remaining internal pg_net crons with a real credential.
--
-- The edge router now requires a service credential for the email automation
-- queue and image maintenance routes. Three scheduled jobs still sent only
-- `x-supabase-cron: true`, a caller-written header that `requireServiceAuth`
-- rejects, so every tick recorded 403 "Service or cron authentication
-- required". `trigger_email_queue_processing()` still posted to the removed
-- `/functions/v1/email` path with a Vault key deploy sync does not populate,
-- so the every-minute email queue drain failed before reaching the live
-- `api-v1-email` function.
--
-- Read `SERVICE_ROLE_KEY` from the Vault: deploy.sh pushes the workflow's
-- SERVICE_ROLE_KEY into that row and compose passes the same value to the
-- edge runtime as SUPABASE_SERVICE_ROLE_KEY. Unschedule by jobid because
-- cron.unschedule(text) only matches jobs owned by the current user, and a
-- name is not unique in pg_cron; then recreate exactly one row per job.

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'process-automation-queue' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;

SELECT cron.schedule('process-automation-queue', '*/5 * * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-email/process/automation',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'SERVICE_ROLE_KEY' LIMIT 1
      ), '')
    ),
    body := jsonb_build_object('triggered_at', NOW(), 'source', 'cron'),
    timeout_milliseconds := 30000
  ) AS request_id;
$$);

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'cleanup-orphan-images' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;

SELECT cron.schedule('cleanup-orphan-images', '0 3 * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-images/cleanup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'SERVICE_ROLE_KEY' LIMIT 1
      ), '')
    ),
    body := '{"gracePeriodHours": 24, "batchSize": 100, "dryRun": false}'::jsonb
  ) AS request_id;
$$);

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'recompress-old-images' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;

SELECT cron.schedule('recompress-old-images', '0 4 * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-images/recompress',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'SERVICE_ROLE_KEY' LIMIT 1
      ), '')
    ),
    body := '{}'::jsonb
  ) AS request_id;
$$);

CREATE OR REPLACE FUNCTION public.trigger_email_queue_processing() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = 'public', 'net', 'vault'
    AS $$
DECLARE
  v_service_key text;
BEGIN
  SELECT decrypted_secret INTO v_service_key
  FROM vault.decrypted_secrets
  WHERE name = 'SERVICE_ROLE_KEY'
  LIMIT 1;

  IF v_service_key IS NULL THEN
    RAISE WARNING 'trigger_email_queue_processing: SERVICE_ROLE_KEY not in vault; skipping';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-email/process',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_service_key
    ),
    body := '{"batchSize": 50, "dryRun": false}'::jsonb,
    timeout_milliseconds := 30000
  );
END;
$$;

DO $$
DECLARE bad int;
BEGIN
  SELECT count(*) INTO bad
  FROM cron.job
  WHERE jobname IN ('process-automation-queue', 'cleanup-orphan-images', 'recompress-old-images')
    AND (
      command LIKE '%x-supabase-cron%'
      OR command NOT LIKE '%Authorization%'
      OR command NOT LIKE '%SERVICE_ROLE_KEY%'
      OR command LIKE '%/functions/v1/email%'
    );

  IF bad > 0 THEN
    RAISE EXCEPTION
      'internal cron jobs still lack the Bearer SERVICE_ROLE_KEY credential';
  END IF;

  SELECT count(*) INTO bad
  FROM cron.job
  WHERE jobname IN ('process-automation-queue', 'cleanup-orphan-images', 'recompress-old-images');

  IF bad <> 3 THEN
    RAISE EXCEPTION
      'expected exactly one live row for each repaired internal cron job, found %', bad;
  END IF;

  SELECT count(*) INTO bad
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'trigger_email_queue_processing'
    AND p.pronargs = 0
    AND p.prosrc LIKE '%http://kong:8000/functions/v1/api-v1-email/process%'
    AND p.prosrc LIKE '%SERVICE_ROLE_KEY%';

  IF bad <> 1 THEN
    RAISE EXCEPTION
      'trigger_email_queue_processing must call the live api-v1-email/process route with SERVICE_ROLE_KEY';
  END IF;
END $$;
