-- Translation cron jobs must present a real service credential.
--
-- These four jobs are the live localization schedules. The older
-- `backfill-*-translations` names were removed by earlier migrations; do not
-- recreate them, because they post to the same paths and would run the same
-- work twice per tick.
--
-- The jobs sent only `x-supabase-cron: true`, a caller-written string, while
-- `api-v1-localization` accepted every POST anonymously. The edge router now
-- requires the service key (or the internal service secret) for queue drains
-- and backfills, so read the key from the Vault at run time and send it as a
-- bearer token. If it is missing the Authorization header is empty and the
-- edge function fails closed instead of running unauthenticated.

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'backfill-untranslated-challenges' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;
SELECT cron.schedule('backfill-untranslated-challenges', '0 */6 * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-localization/backfill-challenges',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'supabase_service_role_key' LIMIT 1
      ), '')
    ),
    body := '{"mode": "full", "limit": 50, "onlyUntranslated": true, "source": "cron"}'::jsonb,
    timeout_milliseconds := 120000
  ) AS request_id;
$$);

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'backfill-untranslated-forum-posts' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;
SELECT cron.schedule('backfill-untranslated-forum-posts', '30 */6 * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-localization/backfill-forum-posts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'supabase_service_role_key' LIMIT 1
      ), '')
    ),
    body := '{"mode": "full", "limit": 50, "onlyUntranslated": true, "source": "cron"}'::jsonb,
    timeout_milliseconds := 120000
  ) AS request_id;
$$);

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'backfill-untranslated-posts' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;
SELECT cron.schedule('backfill-untranslated-posts', '30 */2 * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-localization/backfill-posts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'supabase_service_role_key' LIMIT 1
      ), '')
    ),
    body := '{"mode": "full", "limit": 100, "onlyUntranslated": true, "source": "cron"}'::jsonb,
    timeout_milliseconds := 120000
  ) AS request_id;
$$);

DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'process-translation-queue' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;
SELECT cron.schedule('process-translation-queue', '* * * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-localization/process-queue',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE((
        SELECT decrypted_secret FROM vault.decrypted_secrets
        WHERE name = 'supabase_service_role_key' LIMIT 1
      ), '')
    ),
    body := '{"limit": 20}'::jsonb,
    timeout_milliseconds := 120000
  ) AS request_id;
$$);
