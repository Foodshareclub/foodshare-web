-- Allow the cache to use the deployed Redis REST pair through the existing
-- audited RPC. CREATE OR REPLACE preserves the existing execute grants.
CREATE OR REPLACE FUNCTION public.get_secret_audited(secret_name text, requesting_user_id uuid DEFAULT auth.uid(), request_metadata jsonb DEFAULT '{}'::jsonb) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  secret_value text;
  user_role text;
  allowed_secrets text[];
  access_granted boolean := false;
BEGIN
  -- Get user role from user_roles table (joined with roles)
  SELECT r.name INTO user_role
  FROM public.user_roles ur
  JOIN public.roles r ON ur.role_id = r.id
  WHERE ur.profile_id = requesting_user_id
  LIMIT 1;

  allowed_secrets := ARRAY[
    'UPSTASH_REDIS_URL', 'UPSTASH_REDIS_TOKEN',
    'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'RESEND_API_KEY',
    'OPENAI_API_KEY', 'REVENUECAT_IOS_PUBLIC_KEY', 'REVENUECAT_ANDROID_PUBLIC_KEY'
  ];

  IF secret_name = ANY(allowed_secrets) THEN
    SELECT decrypted_secret INTO secret_value
    FROM vault.decrypted_secrets WHERE name = secret_name;
    access_granted := (secret_value IS NOT NULL);
  END IF;

  INSERT INTO audit.vault_access_log (user_id, user_role, secret_name, access_granted, access_method, ip_address, user_agent, request_id)
  VALUES (requesting_user_id, COALESCE(user_role, 'unknown'), secret_name, access_granted, 'rpc',
    CASE WHEN pg_catalog.pg_input_is_valid(request_metadata->>'ip_address', 'inet')
         THEN (request_metadata->>'ip_address')::inet END,
    request_metadata->>'user_agent', request_metadata->>'request_id');

  RETURN secret_value;
END;
$$;
