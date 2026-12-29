-- Keep the existing 30-day terminal retention and enforce the active
-- queue's 37-day window. Preserve a recent processing claim.
CREATE OR REPLACE FUNCTION public.cleanup_old_queue_items()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_deleted_count integer;
BEGIN
  DELETE FROM public.email_queue
  WHERE (status IN ('completed', 'failed')
         AND created_at < now() - INTERVAL '30 days')
     OR (created_at < now() - INTERVAL '37 days'
         AND (status = 'queued'
              OR (status = 'processing'
                  AND updated_at < now() - INTERVAL '7 days')));

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  RETURN v_deleted_count;
END;
$$;

SELECT public.cleanup_old_queue_items();
