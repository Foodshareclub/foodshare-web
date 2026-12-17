-- OAuth signup device/location context.
--
-- Web Google/Facebook/Apple OAuth registrations complete through GoTrue's
-- `/auth/v1/callback`; native Apple uses `/auth/v1/token?grant_type=id_token`.
-- Neither route passes through the gateway pre-function that captures
-- `signup_client` metadata for password, OTP, magic-link and native-Apple-edge
-- signups. The Kong `oauth-signup-capture` plugin records the callback or
-- id-token request's IP and User-Agent here, and GoTrue's after-user-created
-- PostgreSQL hook links the captured row to the new user before the PKCE flow
-- state is destroyed by the client token exchange.
--
-- The notification trigger reads the context through
-- `get_oauth_signup_context`, renders the same device/location fields as other
-- signups, and clears the row after delivery. Raw IP and User-Agent never enter
-- auth.users metadata on this path. Old rows (for example a provider callback
-- that never created a user) are pruned every 15 minutes.

CREATE TABLE IF NOT EXISTS public.oauth_signup_context (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state uuid UNIQUE,
  provider text,
  subject text,
  client_ip text,
  user_agent text,
  captured_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid,
  claimed_at timestamptz,
  CONSTRAINT oauth_signup_context_signal_check
    CHECK (state IS NOT NULL OR provider IS NOT NULL),
  CONSTRAINT oauth_signup_context_provider_check
    CHECK (provider IS NULL OR provider ~ '^[a-z0-9_]{1,32}$')
);

CREATE INDEX IF NOT EXISTS oauth_signup_context_user_idx
  ON public.oauth_signup_context (user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS oauth_signup_context_captured_idx
  ON public.oauth_signup_context (captured_at);

CREATE INDEX IF NOT EXISTS oauth_signup_context_provider_subject_idx
  ON public.oauth_signup_context (provider, subject)
  WHERE user_id IS NULL;

ALTER TABLE public.oauth_signup_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.oauth_signup_context FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.oauth_signup_context IS
  'Short-lived gateway-captured OAuth callback/id-token device and IP context; linked to auth.users and cleared after the admin notification.';

CREATE OR REPLACE FUNCTION public.record_oauth_signup_context(
  p_state uuid,
  p_provider text,
  p_subject text,
  p_client_ip text,
  p_user_agent text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_provider text := nullif(left(lower(btrim(coalesce(p_provider, ''))), 32), '');
  v_subject text := nullif(left(btrim(coalesce(p_subject, '')), 255), '');
  v_ip text := nullif(left(btrim(coalesce(p_client_ip, '')), 64), '');
  v_agent text := nullif(left(coalesce(p_user_agent, ''), 500), '');
  v_id uuid;
  v_state_exists boolean := true;
BEGIN
  IF p_state IS NULL AND v_provider IS NULL THEN
    RAISE EXCEPTION 'oauth signup context needs a state or provider';
  END IF;

  -- A public callback can send any UUID. Store only states GoTrue actually
  -- issued so random callback traffic cannot grow the context table. When the
  -- flow_state table is absent (test schemas), keep the old accept behavior.
  IF p_state IS NOT NULL AND to_regclass('auth.flow_state') IS NOT NULL THEN
    BEGIN
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM auth.flow_state WHERE id = $1)'
        INTO v_state_exists
        USING p_state;
    EXCEPTION WHEN others THEN
      v_state_exists := true;
    END;
    IF NOT v_state_exists THEN
      RETURN NULL;
    END IF;
  END IF;

  IF p_state IS NULL THEN
    INSERT INTO public.oauth_signup_context (
      provider, subject, client_ip, user_agent
    ) VALUES (
      v_provider, v_subject, v_ip, v_agent
    )
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.oauth_signup_context (
      state, provider, subject, client_ip, user_agent
    ) VALUES (
      p_state, v_provider, v_subject, v_ip, v_agent
    )
    ON CONFLICT (state) DO UPDATE SET
      provider = coalesce(EXCLUDED.provider, public.oauth_signup_context.provider),
      subject = coalesce(EXCLUDED.subject, public.oauth_signup_context.subject),
      client_ip = EXCLUDED.client_ip,
      user_agent = EXCLUDED.user_agent,
      captured_at = now()
    RETURNING id INTO v_id;
  END IF;

  DELETE FROM public.oauth_signup_context
  WHERE captured_at < now() - interval '1 hour'
    AND id <> v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.link_oauth_signup_context(p_input jsonb)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user jsonb := coalesce(p_input->'user', '{}'::jsonb);
  v_user_id uuid;
  v_provider text := nullif(left(lower(btrim(coalesce(
    v_user->'app_metadata'->>'provider',
    v_user->>'provider',
    ''
  ))), 32), '');
  v_ip text := nullif(btrim(coalesce(p_input->'metadata'->>'ip_address', '')), '');
  v_rows integer := 0;
BEGIN
  BEGIN
    v_user_id := nullif(v_user->>'id', '')::uuid;
  EXCEPTION WHEN others THEN
    v_user_id := NULL;
  END;

  IF v_user_id IS NULL OR v_provider IS NULL OR
     v_provider IN ('email', 'phone', 'anonymous') THEN
    RETURN '{}'::json;
  END IF;

  -- PKCE callback: GoTrue set flow_state.user_id in the same transaction,
  -- before this after-user-created hook runs and before /token?grant_type=pkce
  -- destroys the flow state. Link and backfill the provider in one update.
  IF to_regclass('auth.flow_state') IS NOT NULL THEN
    BEGIN
      EXECUTE 'UPDATE public.oauth_signup_context c
                  SET user_id = $1,
                      claimed_at = now(),
                      provider = coalesce(c.provider, f.provider_type)
                 FROM auth.flow_state f
                WHERE f.id = c.state
                  AND f.user_id = $1
                  AND c.user_id IS NULL'
        USING v_user_id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'link_oauth_signup_context: flow_state link failed: %', SQLERRM;
      v_rows := 0;
    END;
  END IF;

  -- ID-token sign-in: the request token's subject was stored with the
  -- provider. GoTrue serializes Identity.provider_id as "id" and also carries
  -- identity_data.sub.
  IF v_rows = 0 AND jsonb_typeof(v_user->'identities') = 'array' THEN
    UPDATE public.oauth_signup_context c
       SET user_id = v_user_id,
           claimed_at = now()
     WHERE c.id = (
       SELECT ctx.id
         FROM public.oauth_signup_context ctx
         JOIN jsonb_array_elements(v_user->'identities') AS ident
           ON lower(coalesce(ident->>'provider', '')) = v_provider
          AND ctx.provider = v_provider
          AND ctx.subject = nullif(btrim(coalesce(
            ident->>'id',
            ident->'identity_data'->>'sub',
            ''
          )), '')
        WHERE ctx.user_id IS NULL
          AND ctx.captured_at > now() - interval '10 minutes'
        ORDER BY ctx.captured_at DESC
        LIMIT 1
     );
    GET DIAGNOSTICS v_rows = ROW_COUNT;
  END IF;

  -- Last resort for a callback without a readable flow state: same provider
  -- and the same gateway-observed IP within the last five minutes. Never link
  -- across providers or without a matching IP when the hook supplies one.
  IF v_rows = 0 THEN
    UPDATE public.oauth_signup_context
       SET user_id = v_user_id,
           claimed_at = now()
     WHERE id = (
       SELECT id
         FROM public.oauth_signup_context
        WHERE user_id IS NULL
          AND captured_at > now() - interval '5 minutes'
          AND (provider = v_provider OR (provider IS NULL AND state IS NOT NULL))
          AND (v_ip IS NULL OR client_ip = v_ip)
        ORDER BY captured_at DESC
        LIMIT 1
     );
    GET DIAGNOSTICS v_rows = ROW_COUNT;
  END IF;

  RETURN '{}'::json;
EXCEPTION WHEN others THEN
  -- The hook runs after the auth transaction commits. A failure here would
  -- fail an otherwise successful OAuth callback, so linking is fail-open.
  RAISE WARNING 'link_oauth_signup_context failed: %', SQLERRM;
  RETURN '{}'::json;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_oauth_signup_context(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'client_ip', client_ip,
    'user_agent', user_agent,
    'provider', provider,
    'captured_at', captured_at
  )
  FROM public.oauth_signup_context
  WHERE user_id = p_user_id
    AND captured_at > now() - interval '10 minutes'
  ORDER BY captured_at DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.clear_oauth_signup_context(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.oauth_signup_context
  WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.prune_oauth_signup_context()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.oauth_signup_context
  WHERE captured_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.record_oauth_signup_context(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.link_oauth_signup_context(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_oauth_signup_context(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clear_oauth_signup_context(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prune_oauth_signup_context() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_oauth_signup_context(uuid, text, text, text, text) TO service_role;
-- GoTrue calls the pg-functions hook as supabase_auth_admin, so that role
-- must be able to resolve the function in the public schema as well as run it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.link_oauth_signup_context(jsonb) TO supabase_auth_admin, service_role;
GRANT EXECUTE ON FUNCTION public.get_oauth_signup_context(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.clear_oauth_signup_context(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.prune_oauth_signup_context() TO service_role;

COMMENT ON FUNCTION public.record_oauth_signup_context(uuid, text, text, text, text) IS
  'Records gateway-captured OAuth callback state or id-token provider/subject with the client IP and User-Agent; service-role only.';
COMMENT ON FUNCTION public.link_oauth_signup_context(jsonb) IS
  'GoTrue after-user-created hook: links the captured OAuth request context to the new user via flow_state or provider subject; fail-open.';
COMMENT ON FUNCTION public.get_oauth_signup_context(uuid) IS
  'Returns the short-lived gateway-captured OAuth request context for the new user, or null when none is linked.';
COMMENT ON FUNCTION public.clear_oauth_signup_context(uuid) IS
  'Deletes the delivered OAuth request context for one user.';
COMMENT ON FUNCTION public.prune_oauth_signup_context() IS
  'Deletes OAuth request contexts older than one hour, including callbacks that never created a user.';

DO $do$
DECLARE
  job record;
BEGIN
  IF to_regprocedure('cron.schedule(text, text, text)') IS NOT NULL
     AND to_regclass('cron.job') IS NOT NULL THEN
    FOR job IN
      SELECT jobid FROM cron.job WHERE jobname = 'oauth-signup-context-prune'
    LOOP
      BEGIN
        PERFORM cron.unschedule(job.jobid);
      EXCEPTION WHEN others THEN
        NULL;
      END;
    END LOOP;

    PERFORM cron.schedule(
      'oauth-signup-context-prune',
      '*/15 * * * *',
      $cron$SELECT public.prune_oauth_signup_context();$cron$
    );
  END IF;
END
$do$;
