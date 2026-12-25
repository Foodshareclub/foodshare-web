-- 20270106000000_referral_storage.sql
--
-- Referral storage (card t_eb4a5a68, migration-lane root of the referral
-- instrumentation plan — decision record: plan comment on t_180be432).
--
-- Surfaces:
--   * public.referral_codes — one lazy-minted random code per inviter.
--     code = random Crockford-base32, 12 chars (~60 bits), NOT derived from
--     the user id (deterministic codes are forgeable by anyone holding the
--     target uuid — the plan's spoofing risk). Writes go through
--     public.mint_referral_code() only; RLS grants owner-read (inviter) and
--     admin-full, no user write policies.
--   * public.referral_attributions — first-touch-wins, one attribution per
--     invitee forever (invitee_id UNIQUE + ON CONFLICT DO NOTHING). Writes go
--     through public.attribute_referral() (SECURITY DEFINER) and the service
--     role only; RLS grants owner-read (invitee), no write policies.
--   * public.mint_referral_code() RETURNS text — SECURITY DEFINER,
--     SET search_path = '', caller = auth.uid() with NO parameter, so a code
--     can never be minted for another user. Lazy once-per-user: an existing
--     non-revoked code is returned as-is. PK (code) is the unique index; a
--     collision retries with a fresh random code (bounded).
--     Decision (flagged for review): "return existing" prefers a NON-REVOKED
--     code — a revoked code must never come back to life through the lazy
--     path, or revocation would be unenforceable for that inviter. If only
--     revoked codes exist, a fresh one is minted.
--   * public.attribute_referral(p_code text) RETURNS boolean — SECURITY
--     DEFINER, SET search_path = ''. One atomic statement: INSERT ... SELECT
--     from the non-revoked code, ON CONFLICT (invitee_id) DO NOTHING;
--     ROW_COUNT = 1 only when THIS call created the attribution. Unknown,
--     revoked, or replayed codes all return false; a NULL caller (anon)
--     returns false without error (instrumentation is best-effort by design).
--
-- Erasure (plan retention line: "attributions/codes cascade on account
-- deletion"): both tables are registered in public.privacy_erasure_registry
-- as delete. referral_attributions.code carries ON DELETE CASCADE so erasing
-- an inviter (registry deletes their codes) cannot orphan or FK-block the
-- invitees' attribution rows — the driver deletes referral_attributions
-- before referral_codes (alphabetical), and the CASCADE covers the codes'
-- dependents. The plan words codes as "revoked on delete"; the registry
-- cannot express revoke, and delete is the stricter privacy posture —
-- flagged for architect confirmation.
--
-- Re-apply safe: CREATE TABLE IF NOT EXISTS, DROP POLICY IF EXISTS +
-- CREATE POLICY, CREATE OR REPLACE FUNCTION, registry INSERT ... ON CONFLICT
-- DO NOTHING.

-- ============================================================================
-- 1. Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.referral_codes (
  code text PRIMARY KEY,
  inviter_id uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.referral_attributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL REFERENCES public.referral_codes(code) ON DELETE CASCADE,
  invitee_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id),
  attributed_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.referral_codes IS
  'Referral codes (t_eb4a5a68): random Crockford-base32 12-char codes (~60 bits), lazy-minted once per inviter via public.mint_referral_code() — RPC-only writes, owner-read + admin-full RLS. revoked_at stamps revocation; a revoked code never attributes again.';
COMMENT ON TABLE public.referral_attributions IS
  'Referral attributions (t_eb4a5a68): first-touch-wins, one row per invitee forever (invitee_id UNIQUE, ON CONFLICT DO NOTHING via public.attribute_referral()). Owner-read RLS; writes are RPC/service-role only. Cascades when the inviter''s code row is erased.';

-- Owner-read is the only client query shape on referral_codes
-- (inviter_id = auth.uid()); the FK column needs its index or every RLS read
-- seq-scans. referral_attributions' owner-read column (invitee_id) is already
-- UNIQUE-indexed.
CREATE INDEX IF NOT EXISTS referral_codes_inviter_idx
  ON public.referral_codes (inviter_id);

-- ============================================================================
-- 2. RLS + grants
-- ============================================================================
-- RLS is the read gate; the privilege layer is the write gate. Default
-- privileges (20260812225000) grant ALL on new public tables to every role,
-- so client write grants must be revoked explicitly or the rls-audit
-- client-write ratchet reddens on a fresh grant-without-policy finding (the
-- debt list only shrinks). consent_receipts (20270101000000) is the
-- RPC-only precedent: REVOKE ALL from client roles, hand back exactly what
-- the RLS policies gate. No user write policies on either table: writes are
-- SECURITY DEFINER RPC-only. Admin holds full access on referral_codes (the
-- card's "admin full", crm_customers precedent); attributions are
-- service/RPC-written even for admins, so no admin policy there at all.

ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_attributions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS referral_codes_owner_read ON public.referral_codes;
CREATE POLICY referral_codes_owner_read ON public.referral_codes
  FOR SELECT TO authenticated
  USING (inviter_id = auth.uid());

DROP POLICY IF EXISTS referral_codes_admin_all ON public.referral_codes;
CREATE POLICY referral_codes_admin_all ON public.referral_codes
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS referral_attributions_owner_read ON public.referral_attributions;
CREATE POLICY referral_attributions_owner_read ON public.referral_attributions
  FOR SELECT TO authenticated
  USING (invitee_id = auth.uid());

-- RPC-only writes: revoke the default-privilege grants, hand back exactly
-- what the policies gate. The SECURITY DEFINER RPCs write as their owner, so
-- callers need no table privilege; anon holds nothing (fail-closed).
-- service_role keeps full access for the growth dashboard (admin client).
REVOKE ALL ON public.referral_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.referral_codes TO authenticated;
GRANT ALL ON public.referral_codes TO service_role;

REVOKE ALL ON public.referral_attributions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.referral_attributions TO authenticated;
GRANT ALL ON public.referral_attributions TO service_role;

-- ============================================================================
-- 3. RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.mint_referral_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_code text;
  v_attempt int := 0;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'mint_referral_code: no authenticated caller';
  END IF;

  -- Lazy once-per-user: an existing non-revoked code is returned as-is.
  SELECT code INTO v_code
    FROM public.referral_codes
   WHERE inviter_id = v_caller
     AND revoked_at IS NULL
   LIMIT 1;
  IF v_code IS NOT NULL THEN
    RETURN v_code;
  END IF;

  <<mint_loop>>
  LOOP
    v_attempt := v_attempt + 1;
    IF v_attempt > 5 THEN
      RAISE EXCEPTION 'mint_referral_code: code collision retry exhausted';
    END IF;

    -- 12 chars x 5 bits = ~60 bits from the CSPRNG, Crockford base32
    -- (no I, L, O, U). NOT derived from the caller's id — deterministic
    -- codes would be forgeable by anyone holding the target uuid.
    -- gen_random_bytes is pgcrypto, which platform.sql installs into the
    -- `extensions` schema; search_path is pinned to '' above, so it must be
    -- schema-qualified (pg_catalog.gen_random_bytes does not exist).
    v_code := (
      SELECT string_agg(
               substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
                      (pg_catalog.get_byte(extensions.gen_random_bytes(12), i) & 31) + 1, 1),
               '' ORDER BY i)
      FROM pg_catalog.generate_series(0, 11) AS i
    );

    BEGIN
      INSERT INTO public.referral_codes (code, inviter_id)
      VALUES (v_code, v_caller);
      RETURN v_code;
    EXCEPTION
      WHEN unique_violation THEN
        -- PK collision at ~2^60 space: regenerate.
        NULL;
    END;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.mint_referral_code() IS
  'Mint (or return the existing non-revoked) referral code for auth.uid() — no parameter, so a code can never be minted for another user (t_eb4a5a68). Random Crockford-base32 12 chars (~60 bits), PK-collision retry bounded at 5. RPC-only write path for public.referral_codes.';

CREATE OR REPLACE FUNCTION public.attribute_referral(p_code text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_rows int;
BEGIN
  IF v_caller IS NULL THEN
    RETURN false;
  END IF;

  -- Atomic lookup-and-insert: the SELECT sees only non-revoked codes, and
  -- ON CONFLICT (invitee_id) DO NOTHING enforces first-touch-wins (one
  -- attribution per invitee, forever). ROW_COUNT = 1 only when this call
  -- created the row; unknown/revoked/replayed codes all return false.
  INSERT INTO public.referral_attributions (code, invitee_id)
  SELECT p_code, v_caller
    FROM public.referral_codes
   WHERE code = p_code
     AND revoked_at IS NULL
  ON CONFLICT (invitee_id) DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

COMMENT ON FUNCTION public.attribute_referral(p_code text) IS
  'Attribute auth.uid() to referral code p_code when it exists and is not revoked; first-touch-wins via ON CONFLICT (invitee_id) DO NOTHING (t_eb4a5a68). Returns true only when this call created the attribution row; replayed/unknown/revoked codes return false.';

-- New routines' default ACL (20261101000000) covers postgres+service_role,
-- but functions still carry the initprivileges PUBLIC grant — product_events
-- strips it explicitly before granting (get_product_event_summary precedent).
-- Mirror that: anon holds nothing at the privilege layer, and the auth.uid()
-- guards are the fail-closed boundary behind it.
REVOKE ALL ON FUNCTION public.mint_referral_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mint_referral_code() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.attribute_referral(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attribute_referral(text) TO authenticated, service_role;

-- ============================================================================
-- 4. Erasure registry (G7: referral rows have no post-erasure retention value)
-- ============================================================================

INSERT INTO public.privacy_erasure_registry (table_name, user_column, action, rationale)
VALUES
  ('referral_attributions', 'invitee_id', 'delete',
   'referral attribution of the erased account; no retention value post-erasure (t_eb4a5a68; plan retention: cascade on account deletion)'),
  ('referral_codes', 'inviter_id', 'delete',
   'referral codes of the erased account; plan says revoke-on-delete but the registry cannot express revoke — delete is the stricter posture; ON DELETE CASCADE on referral_attributions.code removes the dependents (t_eb4a5a68)')
ON CONFLICT (table_name, user_column) DO NOTHING;