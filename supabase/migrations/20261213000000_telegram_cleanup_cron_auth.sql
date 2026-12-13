-- Reschedule telegram-message-cleanup with a real service credential.
--
-- The original schedule (20260621000000) authenticated with the
-- `x-supabase-cron: true` header. That header is a value the caller writes,
-- not a credential: `_shared/service-auth.ts` stopped accepting it, and the
-- route it guards (`/_internal/delete-messages` on telegram-bot-foodshare)
-- now requires a service credential before it touches the deletion queue.
-- The vault already carries `cron_secret` for the estate's other
-- authenticated crons (baseline `cleanup-orphan-images` is the idiom this
-- migration copies), so no new secret is provisioned here.
--
-- Schedule, URL, body and timeout are unchanged from the original job; only
-- the header changes. Unschedule is guarded on job existence and goes by
-- jobid (a name is not unique in pg_cron); the reschedule re-establishes
-- exactly one row with the name.

DO $$
DECLARE
  n int;
BEGIN
  SELECT count(*) INTO n
  FROM cron.job
  WHERE jobname = 'telegram-message-cleanup';

  IF n > 0 THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'telegram-message-cleanup';
  END IF;

  RAISE NOTICE 'telegram-message-cleanup: % row(s) unscheduled for re-auth', n;
END $$;

SELECT cron.schedule('telegram-message-cleanup', '* * * * *', $$
  SELECT net.http_post(
    url := 'http://kong:8000/functions/v1/telegram-bot-foodshare/_internal/delete-messages',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  ) AS request_id;
$$);

-- The check that makes this migration worth more than the reschedule: if the
-- job comes back without the credential (or a forged-header copy survives),
-- the build stops here instead of silently re-arming an unauthenticated
-- caller. Mirrors the verification block in
-- 20261014000000_unschedule_jobs_for_removed_functions.sql.
DO $$
DECLARE
  bad int;
BEGIN
  SELECT count(*) INTO bad
  FROM cron.job
  WHERE jobname = 'telegram-message-cleanup'
    AND (
      command NOT LIKE '%Authorization%'
      OR command NOT LIKE '%cron_secret%'
      OR command LIKE '%x-supabase-cron%'
    );

  IF bad > 0 THEN
    RAISE EXCEPTION
      'telegram-message-cleanup is not carrying the Bearer cron_secret credential';
  END IF;

  SELECT count(*) INTO bad
  FROM cron.job
  WHERE jobname = 'telegram-message-cleanup';

  IF bad <> 1 THEN
    RAISE EXCEPTION
      'telegram-message-cleanup must be exactly one live job, found %', bad;
  END IF;
END $$;