-- Migration: signup velocity limits per IP and device (T&S playbook P0, OWASP OAT-019).
--
-- A registration wave from one network (or one device) must not create unlimited
-- accounts. The limit fires BEFORE auth.users gets a row, so it lives here as a
-- BEFORE INSERT trigger — the one point every creation path passes through:
-- GoTrue /auth/v1/signup (web, iOS, Android) and admin createUser from edge
-- functions. This mirrors the disposable-email trigger (20261214120000); the two
-- fire in alphabetical trigger-name order, so a disposable-domain rejection never
-- consumes a velocity slot.
--
-- Identity comes from raw_user_meta_data->'signup_client', the object the Kong
-- pre-function (volumes/api/kong.yml) captures at the gateway:
--   - gateway_ip: stamped UNCONDITIONALLY by Kong from the connection, so a
--     modified client cannot rotate it. Preferred over the client-preferential
--     'ip' field, which legacy/web clients also send.
--   - user_agent + device_model: the device dimension (Kong fills the UA from
--     the request for native clients; the app sends device_model).
-- Missing identity (admin-created users, legacy clients, Telegram bot signups)
-- skips the check — same pass-through philosophy as the disposable trigger's
-- NULL-email case; there is no key to limit on.
--
-- Limits: 3 accounts/hour per IP and per device — the playbook's suggested
-- starting ceiling (§4 P0). Single constant site below; change both checks
-- together. The per-email dimension of the playbook line is subsumed at the
-- creation boundary: email uniqueness already makes a second INSERT with the
-- same email impossible.
--
-- Counting reuses the existing check_rate_limit(text, int, bigint) JSONB
-- sliding window (rate_limit_entries; canonical DDL 20260215120004, re-created
-- qualified in 20260908000000). The ::bigint cast pins the overload — the
-- legacy (text, int, int) boolean variant is broken for callers (see the
-- 20261101002000 comment) and must never be reached. Verdict handling is
-- fail-closed, matching api-v1-ai: only a JSONB object with allowed=true is an
-- allow; anything else rejects the signup. A rejected INSERT rolls back with
-- the statement, so rejections never consume slots.
--
-- The error message is deliberately generic: it confirms the rejection class
-- without leaking which dimension (IP vs device) tripped it or the threshold.
-- api-v1-auth's Apple sign-in path matches this exact text to answer 429;
-- __tests__/signup-velocity.test.ts pins the contract on both sides.

CREATE OR REPLACE FUNCTION public.enforce_signup_velocity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
-- Builtins and fully-qualified public schema objects only; an empty search_path
-- keeps the function immune to whatever the invoking role's search_path resolves
-- to (same hardening as the disposable trigger).
SET search_path = ''
AS $$
DECLARE
  v_client jsonb := NEW.raw_user_meta_data -> 'signup_client';
  -- Gateway-stamped identity wins over the client-preferential field.
  v_ip text := NULLIF(
    btrim(
      lower(
        coalesce(
          NULLIF(v_client ->> 'gateway_ip', ''),
          v_client ->> 'ip',
          ''
        )
      )
    ),
    ''
  );
  v_ua text := NULLIF(btrim(lower(coalesce(v_client ->> 'user_agent', ''))), '');
  v_model text := NULLIF(btrim(lower(coalesce(v_client ->> 'device_model', ''))), '');
  v_verdict jsonb;
BEGIN
  -- Nothing to key a limit on: let the row through.
  IF v_ip IS NULL AND v_ua IS NULL AND v_model IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_ip IS NOT NULL THEN
    v_verdict := public.check_rate_limit('signup:ip:' || v_ip, 3, 3600000::bigint);
    IF jsonb_typeof(v_verdict) IS DISTINCT FROM 'object'
      OR (v_verdict ->> 'allowed')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'signup rejected: velocity limit exceeded'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF v_ua IS NOT NULL OR v_model IS NOT NULL THEN
    -- The device key hashes the UA: rate_limit_entries must not accumulate raw
    -- user agents (privacy — the registration webhook scrubs them for the same
    -- reason). md5 is a bucket key here, not a security boundary.
    v_verdict := public.check_rate_limit(
      'signup:dev:' || md5(coalesce(v_ua, '') || '|' || coalesce(v_model, '')),
      3,
      3600000::bigint
    );
    IF jsonb_typeof(v_verdict) IS DISTINCT FROM 'object'
      OR (v_verdict ->> 'allowed')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'signup rejected: velocity limit exceeded'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.enforce_signup_velocity() IS
  'T&S P0 (OWASP OAT-019): reject auth.users inserts that exceed 3 account creations per hour per IP or per device, keyed on the Kong-captured signup_client metadata. Fails closed; message contract pinned by __tests__/signup-velocity.test.ts.';

-- Trigger functions are not callable through PostgREST (trigger signature), but
-- revoke the default PUBLIC grant anyway — the estate's function-hygiene pattern
-- (20261101002000). Trigger firing does not check EXECUTE, so this is inert for
-- the enforcement path.
REVOKE ALL ON FUNCTION public.enforce_signup_velocity() FROM PUBLIC;

DROP TRIGGER IF EXISTS enforce_signup_velocity ON auth.users;
CREATE TRIGGER enforce_signup_velocity
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_signup_velocity();

-- rate_limit_entries grows with every signup (and every enrich/cache limit
-- check). No cleanup was ever scheduled for it; the window here is 1h, so an
-- entry older than that is dead weight. cleanup_rate_limit_entries(3600000)
-- deletes exactly the rows no live window can count (strict < on both sides).
SELECT cron.schedule(
  'cleanup-rate-limit-entries',
  '*/30 * * * *',
  $$SELECT public.cleanup_rate_limit_entries(3600000)$$
);
