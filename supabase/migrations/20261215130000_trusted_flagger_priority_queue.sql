-- t_f0901ad6: DSA Art. 16(3) trusted-flagger priority queue.
--
-- "Notices from trusted flaggers queue ahead; decisions without undue delay."
--
-- DSA Art. 16(3) requires providers to GIVE PRIORITY to notices submitted by
-- trusted flaggers and process them expeditiously; Art. 16(6) requires the
-- outcome to reach the notifier without undue delay. A trusted flagger is a
-- body designated by a Member State or the Commission (consumer organisations,
-- food-safety authorities, partner NGOs) — on this estate that designation is
-- operator-granted and lives in the registry below.
--
-- Design decisions (recorded here and in
-- docs/DSA_TRUSTED_FLAGGER_PRIORITY_2026-12-15.md):
--
--   D1  Snapshot at notice time. The trust status of the reporter is stamped
--       onto the report row by a BEFORE INSERT trigger (never by client
--       input) and never changes afterwards. A flagger revoked later does not
--       retroactively deprioritise notices filed while trusted; the report's
--       own history is the record.
--   D2  Priority is QUEUE ordering + a decision budget, never auto-takedown.
--       A single trusted-flagger report does NOT hide or remove content: the
--       auto-hide trigger (20261214140000) is untouched — 3+ distinct open
--       reports from >=24h accounts still gates it. A single report never
--       removes content on this estate; trusted status shortens the human
--       decision clock, it does not replace the human.
--   D3  Decision budget: 24 h for trusted-flagger notices (DSA "expeditiously"
--       / "without undue delay"), aligned with the safety_concern threshold
--       proposed in the SLA design lane (t_6f3c402b, decision D1 pending
--       ratification). The budget is a measurement constant, not a column:
--       the SLA dashboard lane reads reporter_trusted + created_at.
--   D4  Revocation is soft (revoked_at), one row per profile (UNIQUE), and
--       re-designation un-revokes the same row. The registry is designation
--       STATE, not an audit log; the per-report snapshot is what outlives it.
--   D5  Out of scope (recorded, not silent): the forum queue is dormant
--       (no producer in web/edge — t_6f3c402b §3.2); appeals are Art. 20
--       internal complaints, a separate lane; the admin UI for the registry
--       is a follow-up (today designation is admin SQL / PostgREST under the
--       RLS below).
--
-- Security notes (this seat's review of its own change):
--   * Client roles cannot self-designate: the registry holds admin-only RLS
--     (is_admin(), the same predicate as post_reports/appeals/moderation_actions)
--     and no client role can write the snapshot — the trigger assigns
--     reporter_trusted unconditionally on every INSERT, overwriting anything
--     the client sent (the web action also inserts an explicit column list and
--     its zod schema strips unknown keys; the trigger is the authority).
--   * is_trusted_flagger + the stamp trigger are SECURITY DEFINER with pinned
--     empty search_path and fully-qualified references (house pattern,
--     20261215090000); EXECUTE is revoked from client roles — the SLA
--     measurement SQL runs as service_role.
--   * FK class per G7 (20261214040000): profile_id CASCADEs with the
--     designated account (an erased entity leaves the trusted list — GDPR);
--     designated_by SET NULLs (a departed admin does not erase the record).
--
-- Measurement — live breaches of the 24 h budget (admin/service-role):
--   SELECT count(*) FROM public.post_reports
--   WHERE reporter_trusted
--     AND status IN ('pending','ai_reviewed','under_review')
--     AND now() - created_at > INTERVAL '24 hours';
-- and the same CASE pattern for resolved rows (tfr = resolved_at - created_at)
-- feeds the SLA dashboard lane's breach rate.

CREATE TABLE public.trusted_flaggers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    profile_id uuid NOT NULL,
    designated_by uuid,
    designated_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT trusted_flaggers_pkey PRIMARY KEY (id),
    CONSTRAINT trusted_flaggers_profile_id_key UNIQUE (profile_id),
    CONSTRAINT trusted_flaggers_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT trusted_flaggers_designated_by_fkey FOREIGN KEY (designated_by) REFERENCES public.profiles(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.trusted_flaggers IS 'DSA Art. 16(3) registry of trusted flaggers (t_f0901ad6): operator-designated bodies whose notices queue ahead in moderation. Admin-managed (is_admin() RLS); revocation is soft via revoked_at.';
COMMENT ON COLUMN public.trusted_flaggers.profile_id IS 'The designated account. UNIQUE: one row per profile; re-designation after revocation un-revokes the same row (D4). CASCADEs with the account (D4/G7).';
COMMENT ON COLUMN public.trusted_flaggers.designated_by IS 'The admin who designated, ON DELETE SET NULL (G7) — a departed admin does not erase the designation record.';
COMMENT ON COLUMN public.trusted_flaggers.designated_at IS 'When the designation started (this row''s creation or last un-revocation).';
COMMENT ON COLUMN public.trusted_flaggers.revoked_at IS 'Soft-revocation timestamp. NULL = active. Reports keep their snapshot (D1): revocation never retroactively deprioritises notices filed while trusted.';
COMMENT ON COLUMN public.trusted_flaggers.notes IS 'Operator note: which body, the Member-State/Commission designation reference, scope of the designation.';

CREATE OR REPLACE FUNCTION public.update_trusted_flaggers_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.update_trusted_flaggers_updated_at() IS 'Keep updated_at current on trusted_flaggers rows.';

CREATE TRIGGER trusted_flaggers_updated_at BEFORE UPDATE ON public.trusted_flaggers FOR EACH ROW EXECUTE FUNCTION public.update_trusted_flaggers_updated_at();

-- Single source of truth for trusted-flagger status (house rule: one helper,
-- never duplicated inline). SECURITY DEFINER + pinned empty search_path +
-- fully-qualified refs (20261215090000 house pattern) because the registry is
-- admin-only under RLS and the stamp trigger must read it as the reporter.
CREATE OR REPLACE FUNCTION public.is_trusted_flagger(p_profile_id uuid) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.trusted_flaggers tf
        WHERE tf.profile_id = p_profile_id
          AND tf.revoked_at IS NULL
    );
    $$;

COMMENT ON FUNCTION public.is_trusted_flagger(uuid) IS 'DSA Art. 16(3): true when the profile is an ACTIVE trusted flagger (revoked_at IS NULL). SECURITY DEFINER, search_path pinned; EXECUTE revoked from client roles — the SLA measurement SQL runs as service_role.';

-- D1: the snapshot stamp. Assigns reporter_trusted unconditionally on every
-- INSERT — client-supplied values never survive. The BEFORE timing means the
-- stored row is trigger-authoritative regardless of RLS evaluation order.
CREATE OR REPLACE FUNCTION public.stamp_reporter_trusted() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
    NEW.reporter_trusted := public.is_trusted_flagger(NEW.reporter_id);
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.stamp_reporter_trusted() IS 'BEFORE INSERT trigger on post_reports: stamps reporter_trusted from the trusted_flaggers registry (DSA Art. 16(3), D1 snapshot-at-notice-time). Overwrites any client-supplied value.';

-- The snapshot column + queue-ordering index (t_f0901ad6). Ordering itself is
-- consumer-side: getPendingReports (web) leads with reporter_trusted DESC;
-- the index backs that tier and the SLA measurement queries.
ALTER TABLE public.post_reports ADD COLUMN reporter_trusted boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.post_reports.reporter_trusted IS 'DSA Art. 16(3) snapshot: was the reporter a trusted flagger WHEN THE NOTICE WAS FILED (trigger-stamped, never client input, never changes after — D1). Trusted notices queue ahead and carry the 24 h decision budget (D3).';

CREATE INDEX idx_post_reports_trusted_queue ON public.post_reports USING btree (reporter_trusted, created_at DESC);

CREATE TRIGGER on_post_report_stamp_trusted
    BEFORE INSERT ON public.post_reports
    FOR EACH ROW
    EXECUTE FUNCTION public.stamp_reporter_trusted();

-- RLS + grants, appeals shape (20261214150000): admins designate and revoke
-- through the table; there is no client-facing read. No DELETE policy — D4
-- soft revocation keeps the designation record.
ALTER TABLE public.trusted_flaggers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins can view trusted flaggers" ON public.trusted_flaggers FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY "Admins can designate trusted flaggers" ON public.trusted_flaggers FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY "Admins can update trusted flaggers" ON public.trusted_flaggers FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, UPDATE, SELECT ON public.trusted_flaggers FROM PUBLIC, anon;
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.trusted_flaggers FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.trusted_flaggers TO authenticated;
GRANT ALL ON public.trusted_flaggers TO service_role;

-- Trigger/internal functions: no client EXECUTE (house pattern,
-- 20261215090000). service_role keeps is_trusted_flagger for the SLA
-- measurement lane.
REVOKE EXECUTE ON FUNCTION public.is_trusted_flagger(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.stamp_reporter_trusted() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_trusted_flaggers_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_trusted_flagger(uuid) TO service_role;
