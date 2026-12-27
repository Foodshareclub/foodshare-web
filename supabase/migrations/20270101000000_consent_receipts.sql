-- 20270101000000_consent_receipts.sql
--
-- Cookie/analytics consent receipts + withdrawal (card t_1d8ea7b9).
--
-- Build-vs-buy CMP decision: BUILD — see docs/CONSENT_CMP_BUILD_VS_BUY_2026-12-22.md.
-- One analytics vendor (GA4), no ad-tech stack, zero-cost policy; a purchased
-- CMP would add a third-party script and cost without covering a surface we
-- do not have.
--
-- Surfaces:
--   * public.consent_receipts — append-only consent ledger. One row per
--     consent event (grant or re-grant); withdrawal stamps withdrawn_at on
--     the latest active row for the subject rather than deleting it, so the
--     Art. 7(1) "demonstrate consent" record survives. user_id is nullable
--     (anonymous visitors consent pre-login via a client visitor id).
--   * public.consent_receipts_audit() — AFTER INSERT / AFTER UPDATE OF
--     withdrawn_at trigger writing public.audit_logs (G7 trail; the audit
--     row is the queryable "audit logged" surface, admin-view policy already
--     exists on audit_logs).
--   * privacy_erasure_registry — consent_receipts.user_id classified
--     anonymize (G7): the consent trail is retained, the subject nulled.
--
-- Write path is the api-v1-consent edge function (service-role client);
-- anon/authenticated get no table access.

-- ============================================================================
-- 1. Table
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.consent_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id text NOT NULL UNIQUE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  visitor_id text,
  purposes jsonb NOT NULL DEFAULT '{}'::jsonb,
  policy_version text NOT NULL DEFAULT '2026-12-22',
  source text NOT NULL DEFAULT 'web'
    CHECK (source IN ('web', 'ios', 'android', 'api')),
  ip_hash text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  CONSTRAINT consent_receipts_purposes_object
    CHECK (jsonb_typeof(purposes) = 'object'),
  CONSTRAINT consent_receipts_subject_present
    CHECK (user_id IS NOT NULL OR (visitor_id IS NOT NULL AND visitor_id <> ''))
);

-- migration-safety: allow create-index-not-concurrent (table created above in this migration)
CREATE INDEX IF NOT EXISTS consent_receipts_user_created_idx
  ON public.consent_receipts (user_id, created_at DESC);
-- migration-safety: allow create-index-not-concurrent (table created above in this migration)
CREATE INDEX IF NOT EXISTS consent_receipts_visitor_created_idx
  ON public.consent_receipts (visitor_id, created_at DESC)
  WHERE visitor_id IS NOT NULL;

COMMENT ON TABLE public.consent_receipts IS
  'Cookie/analytics consent ledger (t_1d8ea7b9): append-only; latest active row per subject is current consent. Withdrawal stamps withdrawn_at (never deletes) so Art. 7(1) proof survives. Written by api-v1-consent (service role) only.';
COMMENT ON COLUMN public.consent_receipts.receipt_id IS
  'Client-visible receipt id (cr_<random>), returned to the subject on record; the id a data subject quotes when exercising rights.';
COMMENT ON COLUMN public.consent_receipts.purposes IS
  'Purpose -> boolean map, e.g. {"analytics": true, "marketing": false}. Keys are consent purposes, not cookie names.';
COMMENT ON COLUMN public.consent_receipts.ip_hash IS
  'sha256(ip + server salt), never the raw address — consent is provable without retaining the subject network identity.';

ALTER TABLE public.consent_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.consent_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.consent_receipts TO service_role;

-- ============================================================================
-- 2. Audit trigger -> public.audit_logs (G7)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.consent_receipts_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  INSERT INTO public.audit_logs (user_id, action, resource_type, resource_id, metadata)
  VALUES (
    NEW.user_id,
    CASE WHEN NEW.withdrawn_at IS NOT NULL AND OLD.withdrawn_at IS NULL
         THEN 'consent.withdrawn'
         ELSE 'consent.recorded' END,
    'consent_receipt',
    NEW.receipt_id,
    jsonb_build_object(
      'purposes', NEW.purposes,
      'policy_version', NEW.policy_version,
      'source', NEW.source,
      'visitor_id', NEW.visitor_id
    )
  );
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consent_receipts_audit() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.consent_receipts_audit() IS
  'Consent ledger audit trail (t_1d8ea7b9): writes public.audit_logs on every insert and on withdrawal stamp; resource_id is the receipt_id.';

DROP TRIGGER IF EXISTS consent_receipts_audit_trg ON public.consent_receipts;
CREATE TRIGGER consent_receipts_audit_trg
  AFTER INSERT OR UPDATE OF withdrawn_at ON public.consent_receipts
  FOR EACH ROW EXECUTE FUNCTION public.consent_receipts_audit();

-- ============================================================================
-- 3. Erasure registry (G7: trail retained, subject nulled)
-- ============================================================================

INSERT INTO public.privacy_erasure_registry (table_name, user_column, action, rationale)
VALUES ('consent_receipts', 'user_id', 'anonymize',
        'consent audit trail retained (G7, t_1d8ea7b9); FK is ON DELETE SET NULL so erasure nulls the subject')
ON CONFLICT (table_name, user_column) DO NOTHING;