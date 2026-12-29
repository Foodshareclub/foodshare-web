-- 20270113000000_referral_inviter_ref.sql
--
-- Inviter reference for an invitee's own referral attribution (follow-up to
-- t_eb4a5a68 / t_40ec8d13).
--
-- The referral_signup event carries the plan's PII-free inviter reference:
-- sha256hex12(inviter user id) — the first 12 hex chars of the SHA-256 of the
-- inviter's uuid text. public.referral_attributions holds code + invitee_id
-- only, and public.referral_codes is owner-read for the inviter, so the
-- invitee's client cannot derive the inviter id under RLS (the web lane's
-- select of a non-existent referral_attributions.inviter_id silently wrote no
-- signup event). This SECURITY DEFINER function resolves the reference for
-- auth.uid()'s own attribution row and returns NULL when the caller has none;
-- the raw inviter id never leaves the database.
--
-- Re-apply safe: CREATE OR REPLACE FUNCTION, idempotent COMMENT/REVOKE/GRANT.

CREATE OR REPLACE FUNCTION public.referral_inviter_ref()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.left(
           pg_catalog.encode(extensions.digest(rc.inviter_id::text, 'sha256'), 'hex'),
           12
         )
    FROM public.referral_attributions ra
    JOIN public.referral_codes rc ON rc.code = ra.code
   WHERE ra.invitee_id = auth.uid()
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.referral_inviter_ref() IS
  'PII-free inviter reference (first 12 hex chars of sha256(inviter_id::text)) for auth.uid()''s own referral attribution; NULL when the caller has no attribution. SECURITY DEFINER so the invitee never reads referral_codes (follow-up to t_eb4a5a68 / t_40ec8d13).';

-- New routines carry the default PUBLIC execute grant; strip it explicitly
-- (consent_receipts / referral RPC precedent): anon holds nothing, the
-- auth.uid() lookup is the fail-closed boundary behind the privilege layer.
REVOKE ALL ON FUNCTION public.referral_inviter_ref() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.referral_inviter_ref() TO authenticated, service_role;
