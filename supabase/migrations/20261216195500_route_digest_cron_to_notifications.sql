-- Keep the three existing postgres-owned schedules. pg_net returns a request
-- id on enqueue even for retired endpoints, so cron success alone is not a receipt.
CREATE OR REPLACE FUNCTION public.trigger_digest_edge_function(p_frequency text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  service_key text;
BEGIN
  IF p_frequency IS NULL OR p_frequency NOT IN ('hourly', 'daily', 'weekly') THEN
    RAISE EXCEPTION 'Invalid digest frequency';
  END IF;
  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets
    WHERE name = 'SERVICE_ROLE_KEY';
  IF nullif(btrim(service_key), '') IS NULL THEN
    RAISE EXCEPTION 'Missing digest service credential';
  END IF;
  RETURN net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-notifications/digest/process',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || service_key
    ),
    body := jsonb_build_object('frequency', p_frequency, 'limit', 100),
    timeout_milliseconds := 60000
  );
END;
$$;
REVOKE ALL ON FUNCTION public.trigger_digest_edge_function(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_digest_edge_function(text) TO postgres, service_role;
