-- Migration: block disposable-email signups at the database boundary.
--
-- T&S playbook P0 (OWASP OAT-019): a disposable inbox lets one actor register
-- unlimited accounts. The denylist must fire BEFORE auth.users gets a row, so
-- it lives here as a BEFORE INSERT trigger — the one point every creation
-- path passes through: GoTrue /auth/v1/signup (web, iOS, Android) and
-- admin createUser from edge functions.
--
-- The edge layer (_shared/disposable-email.ts, enforced in the api-v1-auth
-- Apple sign-in path) checks the same list earlier with a clear error.
-- __tests__/disposable-email.test.ts keeps the two copies identical.
--
-- Scope: account CREATION only. Email UPDATEs (address changes after signup)
-- are not covered. Phone-only signups (NULL email) pass through. The error
-- message is deliberately generic: it confirms the rejection class without
-- enumerating the list or leaking which domain tripped it.
--
-- Refresh (playbook: weekly): keep the ARRAY below byte-identical to
-- DISPOSABLE_EMAIL_DOMAINS in _shared/disposable-email.ts — the parity test
-- fails on drift, in the same commit that changes either.

CREATE OR REPLACE FUNCTION public.block_disposable_signup_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
-- Builtins only; an empty search_path keeps the function immune to
-- whatever the invoking role's search_path resolves to.
SET search_path = ''
AS $$
DECLARE
  blocked_domains text[] := ARRAY[
    '10minutemail.com',
    '10minutemail.net',
    '10minutemail.org',
    '10minutenemail.com',
    '10minutename.com',
    'disposablemail.com',
    'dispostable.com',
    'emailondeck.com',
    'fakeinbox.com',
    'getnada.com',
    'guerrillamail.biz',
    'guerrillamail.co.uk',
    'guerrillamail.com',
    'guerrillamail.de',
    'guerrillamail.info',
    'guerrillamail.net',
    'guerrillamail.org',
    'guerrillamail.us',
    'maildrop.cc',
    'mailnesia.com',
    'mailexpire.com',
    'mailinator.com',
    'mailinator.net',
    'mailinator.org',
    'mintemail.com',
    'sharklasers.com',
    'sneakmail.net',
    'spamgourmet.com',
    'temp-mail.org',
    'tempinbox.com',
    'tempinbox.net',
    'tempmail.org',
    'tempmailaddress.com',
    'tempmailo.com',
    'throwaway.email',
    'throwawaymail.com',
    'trashmail.com',
    'yopmail.com',
    'yopmail.fr'
  ];
  v_domain text;
  v_entry text;
BEGIN
  IF NEW.email IS NULL THEN
    -- Phone-only signup: no email domain to check.
    RETURN NEW;
  END IF;

  -- Domain = everything after the LAST '@', lowercased, trailing dots
  -- stripped. Matches the edge module's emailDomain() exactly.
  v_domain := rtrim(
    lower(reverse(split_part(reverse(trim(NEW.email)), '@', 1))),
    '.'
  );

  IF v_domain = '' THEN
    -- Malformed address; the email schemas upstream reject it. Not this
    -- trigger's job to add a second failure mode.
    RETURN NEW;
  END IF;

  FOREACH v_entry IN ARRAY blocked_domains
  LOOP
    -- Exact domain, or a subdomain of it. String comparison only — no LIKE
    -- metacharacter semantics to reason about if a future entry changes.
    IF v_domain = v_entry
      OR right(v_domain, char_length(v_entry) + 1) = '.' || v_entry THEN
      RAISE EXCEPTION 'signup rejected: disposable email domain'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.block_disposable_signup_email() IS
  'T&S P0 (OWASP OAT-019): reject auth.users inserts whose email domain is a known disposable provider. Mirrors _shared/disposable-email.ts; parity test enforces.';

DROP TRIGGER IF EXISTS block_disposable_signup_email ON auth.users;
CREATE TRIGGER block_disposable_signup_email
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.block_disposable_signup_email();
