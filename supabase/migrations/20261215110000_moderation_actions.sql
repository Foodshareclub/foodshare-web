-- t_3ed4dafc: DSA statement-of-reasons store — one row per moderation action.
--
-- DSA Art. 17 requires informing an affected member WHY content was
-- restricted; the estate's own REPORTING_AND_APPEALS.md says the same
-- ("Record the rule cited and the evidence category for every action"). This
-- table is the per-action record the enforcement notification and the
-- quarterly transparency summary read from: the user-facing
-- statement_of_reasons, the rule cited, and the evidence category considered.
--
-- Write paths (all admin-gated; inventoried in-tree, not assumed):
--   * auto_hide_trigger   — auto_hide_reported_listing() writes a
--     standardized statement on the actual active->hidden transition
--     (CREATE OR REPLACE below).
--   * report_resolution   — resolvePostReport (web server action) records
--     the moderator's statement for enforcement outcomes.
--   * admin_listing_action — api-v1-admin listings handlers and the web
--     direct path (deactivate / delete / activate / reject / approve).
--   * admin_user_action   — api-v1-admin user ban.
--
-- Append-only by design: admins get SELECT + INSERT under RLS; there is no
-- UPDATE/DELETE policy and no other client-role grant. Corrections are new
-- rows, never edits — "moderator decisions are auditable in both
-- directions" (REPORTING_AND_APPEALS.md) requires a trustworthy trail.
--
-- FKs follow the G7 audit-trail rule (20261214040000_account_erasure_cascade):
-- references to user-owned artifacts are ON DELETE SET NULL so an erasure or
-- a deleted post never deletes the enforcement record — transparency
-- reporting needs it to outlive the content. actor_id (the moderator) is the
-- same class: a departed admin's id goes with them, the action stays.
--
-- Not backfilled: pre-existing actions have no reconstructable user-facing
-- statement (the notes fields on the older tables are internal text, not
-- DSA notices). The record starts here.
--
-- The forum surface is NOT covered by this table and does not need to be:
-- forum_moderator_logs already carries reason per action (baseline).

CREATE TABLE public.moderation_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    action_type text NOT NULL,
    source text NOT NULL,
    post_id bigint,
    actor_id uuid,
    related_report_id uuid,
    rule_cited text,
    evidence_category text,
    statement_of_reasons text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT moderation_actions_pkey PRIMARY KEY (id),
    CONSTRAINT moderation_actions_action_type_check CHECK ((action_type = ANY (ARRAY['listing_hidden'::text, 'listing_removed'::text, 'listing_reactivated'::text, 'warning_sent'::text, 'user_banned'::text]))),
    CONSTRAINT moderation_actions_source_check CHECK ((source = ANY (ARRAY['auto_hide_trigger'::text, 'report_resolution'::text, 'admin_listing_action'::text, 'admin_user_action'::text]))),
    CONSTRAINT moderation_actions_statement_length_check CHECK (((char_length(statement_of_reasons) >= 10) AND (char_length(statement_of_reasons) <= 2000))),
    CONSTRAINT moderation_actions_rule_cited_length_check CHECK (((rule_cited IS NULL) OR ((char_length(rule_cited) >= 2) AND (char_length(rule_cited) <= 200)))),
    CONSTRAINT moderation_actions_evidence_category_length_check CHECK (((evidence_category IS NULL) OR ((char_length(evidence_category) >= 2) AND (char_length(evidence_category) <= 100))))
);

COMMENT ON TABLE public.moderation_actions IS 'DSA statement-of-reasons store (t_3ed4dafc): one append-only row per moderation action, carrying the user-facing reason, rule cited, and evidence category. Read by admins/service-role for enforcement notices and transparency reporting.';
COMMENT ON COLUMN public.moderation_actions.action_type IS 'The enforcement class: listing_hidden, listing_removed, listing_reactivated, warning_sent, user_banned.';
COMMENT ON COLUMN public.moderation_actions.source IS 'Which write path recorded it: auto_hide_trigger, report_resolution, admin_listing_action, admin_user_action.';
COMMENT ON COLUMN public.moderation_actions.post_id IS 'Target listing, ON DELETE SET NULL — the record outlives the content it restricted (G7 audit-trail rule).';
COMMENT ON COLUMN public.moderation_actions.actor_id IS 'The moderator, ON DELETE SET NULL — a departed admin does not erase the record. NULL for automated actions.';
COMMENT ON COLUMN public.moderation_actions.related_report_id IS 'The report that triggered/justified the action, when one did.';
COMMENT ON COLUMN public.moderation_actions.rule_cited IS 'The guideline section cited for the action (REPORTING_AND_APPEALS.md: every action records the rule cited).';
COMMENT ON COLUMN public.moderation_actions.evidence_category IS 'Evidence category considered — a category, never the raw evidence itself.';
COMMENT ON COLUMN public.moderation_actions.statement_of_reasons IS 'User-facing reason text (10-2000 chars): what the affected member is told and why. English today; translation happens at notice-render (follow-up).';

ALTER TABLE public.moderation_actions ADD CONSTRAINT moderation_actions_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE SET NULL;
ALTER TABLE public.moderation_actions ADD CONSTRAINT moderation_actions_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.moderation_actions ADD CONSTRAINT moderation_actions_related_report_id_fkey FOREIGN KEY (related_report_id) REFERENCES public.post_reports(id) ON DELETE SET NULL;

CREATE INDEX idx_moderation_actions_post_id ON public.moderation_actions USING btree (post_id);
CREATE INDEX idx_moderation_actions_created_at ON public.moderation_actions USING btree (created_at DESC);

ALTER TABLE public.moderation_actions ENABLE ROW LEVEL SECURITY;

-- Admins only, same shape as appeals (20261214150000): the affected member
-- does NOT read this table — the enforcement notification carries the
-- statement (DSA Art. 17 delivery is the notification lane's job, open G3
-- item). Transparency reporting aggregates via admin/service-role.
CREATE POLICY "Admins can view moderation actions" ON public.moderation_actions FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY "Admins can record moderation actions" ON public.moderation_actions FOR INSERT TO authenticated WITH CHECK (public.is_admin());

-- Append-only under grants as well as policy: client roles hold SELECT +
-- INSERT (admin-gated by RLS) and nothing else. MAINTAIN stays revoked —
-- the column-privilege contract rejects it for client roles (31215d7a).
REVOKE ALL ON public.moderation_actions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.moderation_actions TO authenticated;
GRANT ALL ON public.moderation_actions TO service_role;

-- The automated enforcement path now carries its own statement. Body of the
-- hide transition is UNCHANGED from 20261214140000 (t_d593863a); the only
-- addition is the moderation_actions INSERT inside the existing IF FOUND
-- block, so the hide itself, the activity log, and the transition guard are
-- byte-identical behavior plus one more write.
CREATE OR REPLACE FUNCTION public.auto_hide_reported_listing()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_threshold constant integer := 3;
    v_trusted_count integer;
BEGIN
    -- Distinct reporters whose reports are still open AND who clear the
    -- estate trust bar (account age >= 24h). Fail-closed: a missing profile
    -- row yields false from is_account_old_enough, so the report does not
    -- count toward the threshold.
    SELECT count(DISTINCT pr.reporter_id)
      INTO v_trusted_count
      FROM public.post_reports pr
     WHERE pr.post_id = NEW.post_id
       AND pr.status IN ('pending', 'ai_reviewed', 'under_review')
       AND public.is_account_old_enough(pr.reporter_id, 24);

    IF v_trusted_count < v_threshold THEN
        RETURN NEW;
    END IF;

    -- Transition-guarded hide: only an active post flips; an owner-deactivated
    -- or already-hidden post is a no-op (and writes no log).
    UPDATE public.posts
       SET is_active = false,
           updated_at = now()
     WHERE id = NEW.post_id
       AND is_active = true;

    IF FOUND THEN
        INSERT INTO public.post_activity_logs
            (post_id, actor_id, activity_type, metadata)
        VALUES
            (NEW.post_id, NULL, 'hidden',
             jsonb_build_object(
                 'auto_hidden', true,
                 'threshold', v_threshold,
                 'distinct_trusted_reporters', v_trusted_count,
                 'triggered_by_report', NEW.id
             ));

        -- DSA statement-of-reasons (t_3ed4dafc): the automated restriction
        -- carries its own user-facing reason. Standardized text; the notice
        -- layer translates at render time.
        INSERT INTO public.moderation_actions
            (action_type, source, post_id, actor_id, related_report_id,
             rule_cited, evidence_category, statement_of_reasons)
        VALUES
            ('listing_hidden', 'auto_hide_trigger', NEW.post_id, NULL, NEW.id,
             'Community Guidelines section 5 (What happens when rules break)',
             'multiple member reports',
             'Your listing was temporarily hidden while our moderators review it. It received at least 3 reports from members. If the review finds no rule was broken, the listing will be restored. You can appeal this decision - see the appeal link in your notification.');
    END IF;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.auto_hide_reported_listing() IS
    'T&S P1 auto-hide (t_d593863a): hides an active listing once 3+ distinct open reports from trusted (>=24h) accounts exist; reversible by admins; logs the transition without reporter identities. Since t_3ed4dafc also writes the DSA statement-of-reasons row.';
