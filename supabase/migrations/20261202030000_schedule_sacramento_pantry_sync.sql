CREATE OR REPLACE FUNCTION public.invoke_partner_sacramento_sync()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  project_url text;
  service_key text;
BEGIN
  SELECT nullif(decrypted_secret, '') INTO project_url
  FROM vault.decrypted_secrets
  WHERE name = 'automation_project_url'
  LIMIT 1;

  SELECT decrypted_secret INTO service_key
  FROM vault.decrypted_secrets
  WHERE name IN ('SUPABASE_SERVICE_ROLE_KEY', 'SERVICE_ROLE_KEY')
    AND nullif(decrypted_secret, '') IS NOT NULL
  ORDER BY (name = 'SUPABASE_SERVICE_ROLE_KEY') DESC
  LIMIT 1;

  IF service_key IS NULL THEN
    RAISE EXCEPTION 'Sacramento pantry sync service credential is missing';
  END IF;

  RETURN net.http_post(
    url := rtrim(coalesce(project_url, 'http://kong:8000'), '/') ||
      '/functions/v1/api-v1-partner-sacramento-sync?mode=sync',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Authorization', 'Bearer ' || service_key),
    timeout_milliseconds := 120000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.invoke_partner_sacramento_sync() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoke_partner_sacramento_sync() TO postgres, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'partner-sacramento-sync',
      '41 10 * * *',
      'SELECT public.invoke_partner_sacramento_sync();'
    );
  END IF;
END;
$$;
