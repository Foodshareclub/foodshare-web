-- Distinct states keep legacy pending rows and their consolidation RPC
-- separate from validated SendRequests written by the orchestrator.
ALTER TABLE public.notification_queue
  DROP CONSTRAINT IF EXISTS notification_queue_status_check,
  ADD CONSTRAINT notification_queue_status_check CHECK (status IN (
    'pending', 'consolidated', 'sent', 'dropped', 'failed',
    'deferred', 'delivering', 'rescheduled'
  )),
  ADD COLUMN IF NOT EXISTS dispatched_at timestamptz;
CREATE INDEX IF NOT EXISTS notification_deferred_due_idx
  ON public.notification_queue (scheduled_for, id) WHERE status = 'deferred';

CREATE OR REPLACE FUNCTION public.dispatch_deferred_notifications()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  credential text;
  dispatched integer;
BEGIN
  -- Never replay an ambiguous provider result automatically.
  UPDATE public.notification_queue
     SET status = 'failed', processed_at = now(), error_message = 'Delivery receipt timed out'
   WHERE status = 'delivering' AND updated_at < now() - interval '10 minutes';

  IF NOT EXISTS (SELECT 1 FROM public.notification_queue
    WHERE status = 'deferred' AND scheduled_for <= now()) THEN
    RETURN 0;
  END IF;
  SELECT decrypted_secret INTO credential FROM vault.decrypted_secrets
    WHERE name = 'SERVICE_ROLE_KEY';
  IF nullif(btrim(credential), '') IS NULL THEN
    RAISE EXCEPTION 'Missing deferred notification credential';
  END IF;

  -- pg_net starts only after commit. Retry transport failures before a claim,
  -- while an atomic conditional UPDATE at the endpoint prevents duplicate sends.
  WITH due AS (
    SELECT id FROM public.notification_queue
    WHERE status = 'deferred' AND scheduled_for <= now()
      AND (dispatched_at IS NULL OR dispatched_at < now() - interval '2 minutes')
    ORDER BY scheduled_for, id LIMIT 20 FOR UPDATE SKIP LOCKED
  ), dispatched_rows AS (
    UPDATE public.notification_queue q SET dispatched_at = now()
      FROM due WHERE q.id = due.id RETURNING q.id
  )
  SELECT count(net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-notifications/deferred/deliver',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || credential),
    body := jsonb_build_object('id', id),
    timeout_milliseconds := 60000
  )) INTO dispatched FROM dispatched_rows;
  RETURN dispatched;
END;
$$;
REVOKE ALL ON FUNCTION public.dispatch_deferred_notifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_deferred_notifications() TO postgres;
SELECT cron.schedule('notification-deferred-delivery', '* * * * *',
  'SELECT public.dispatch_deferred_notifications()');
