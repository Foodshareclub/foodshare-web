-- The queue holds permanently failed emails and has no per-row review status.
-- Report the current backlog and preserve the distinct review event type.
ALTER TABLE public.email_health_events
  DROP CONSTRAINT email_health_events_event_type_check,
  DROP CONSTRAINT valid_event_type,
  ADD CONSTRAINT email_health_events_event_type_check CHECK (
    event_type IN (
      'circuit_opened', 'circuit_half_opened', 'circuit_closed',
      'manual_reset', 'manual_disable', 'quota_warning', 'quota_exhausted',
      'provider_failure', 'all_providers_exhausted', 'dlq_review_needed'
    )
  );

DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  -- The baseline job may be owned by postgres while deploy runs as supabase_admin.
  FOR v_job_id IN SELECT jobid FROM cron.job WHERE jobname = 'email-dlq-review-alert' LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
  PERFORM cron.schedule('email-dlq-review-alert', '0 9 * * *', $job$
  INSERT INTO public.email_health_events (event_type, severity, message, metadata)
  SELECT
    'dlq_review_needed',
    'warning',
    format('Dead letter queue has %s permanently failed emails', count(*)),
    jsonb_build_object(
      'count', count(*),
      'oldest_email', min(created_at),
      'providers_failed', jsonb_agg(DISTINCT failed_providers)
    )
  FROM public.email_dead_letter_queue
  HAVING count(*) > 0;
  $job$);
END;
$schedule$;
