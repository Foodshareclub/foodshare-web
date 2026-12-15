-- t_5a4dbb05: Confidence-based AI moderation tiering with monitored auto-actions.
--
-- The schema anticipated AI verdicts on reports from the baseline
-- (post_reports.ai_analysis / ai_severity_score / ai_recommended_action /
-- ai_confidence, the 'ai_reviewed' status, the severity-ordered admin queue in
-- web src/lib/data/reports.ts, and the severity line in the Telegram report
-- notification) — but no writer ever routed them: the verdict columns had no
-- tiering consumer, and the only writer (the web createPostReport action)
-- updated under the reporter's session, which the admin-only UPDATE RLS policy
-- refuses (silent no-op), and its AI endpoint (/api/moderation/analyze) does
-- not exist. Net effect: zero AI verdicts in the database today. This
-- migration lands the tiering mechanism + the security boundary so a verdict,
-- whenever a producer lands, is routed deterministically at the choke point.
--
-- Tiering (the card's contract):
--   very high confidence -> AUTO-ACTION with monitoring (hide, capped, audited)
--   mid confidence       -> fast human queue ('ai_reviewed', severity-ordered)
--   low confidence       -> escalate with context ('under_review' + ai_analysis)
--
-- Design decisions (recorded here and in docs/AI_MODERATION_TIERING_2026-12-15.md):
--   D1  Single source for the thresholds: ai_moderation_tier(). AUTO >= 0.95
--       matches the estate's existing auto-classification convention
--       (api-v1-products AUTO_CLASSIFICATION_THRESHOLD,
--       docs/listing-classification.md); FAST >= 0.70 aligns with the admin
--       queue's existing "high severity >= 70" surfacing. Tuning happens in
--       one place, never inline.
--   D2  Auto-action whitelist = hide_post ONLY, at any confidence. remove_post,
--       ban_user, warn_user, dismiss, escalate are human-only at every
--       confidence level: a single AI verdict never removes content or bans a
--       member (same posture as the trusted-flagger lane, t_f0901ad6 D2, and
--       Playbook P1 "never a single report"). Hide is reversible (admin
--       reactivate path), appealable (appeals lane), and logged (DSA Art. 17
--       statement row).
--   D3  Monitored auto-actions: a 24h rolling cap (constant below) fails CLOSED
--       to the human queue when exceeded — a runaway or adversarial classifier
--       cannot mass-hide; every cap hit is logged (the downgrade marker is the
--       monitoring signal). Every auto-action writes the moderation_actions
--       statement row (transparency metrics aggregate it without a source
--       filter, 20261215120000) and the transition log.
--   D4  The verdict columns are service-role-writable ONLY: the table-level
--       UPDATE on post_reports is revoked from client roles and the exact
--       resolution columns granted back (F1 shape, 20261106000000 — a
--       column-level REVOKE alone cannot subtract from a table-level GRANT).
--       A reporter can never self-award (or forge) a verdict to auto-hide a
--       competitor's listing; the trigger is the authority over the status
--       transition, like the reporter_trusted stamp (t_f0901ad6). The web
--       write path rides the server-only admin client
--       (foodshare-web src/lib/supabase/admin.ts).
--   D5  Escalation must stay VISIBLE: the low tier moves the report to
--       'under_review' so the senior queue sees it WITH the ai_analysis
--       context bundle on the row; the web admin queue filter includes
--       'under_review' (same change) — escalation never hides a report from
--       the queue.
--   D6  Open reports only: a verdict landing on a resolved/dismissed report is
--       recorded by the writer but triggers no enforcement and no status
--       change. Re-verdicts on open reports re-tier (a restored listing can be
--       re-hidden by a new verdict; the audit trail keeps both rows).
--
-- Security notes (this seat's review of its own change):
--   * route_ai_moderation_verdict is SECURITY DEFINER with pinned empty
--     search_path and fully-qualified references (house pattern,
--     20261215090000); EXECUTE is revoked from client roles — direct calls are
--     service-role/owner only, triggers fire regardless.
--   * The trigger writes only where the existing enforcement precedents write
--     (posts.is_active transition guard, post_activity_logs, moderation_actions
--     append-only) — no new write surface, no recursion (it never writes
--     post_reports rows other than NEW).
--   * The column REVOKE closes the forgery path at the privilege layer, not
--     RLS: even a future policy gap cannot let a client role write a verdict.
--     Admins resolve reports through resolvePostReport (status/moderator
--     columns only — unaffected).
--   * Residual risk (recorded, not silent): a crafted REPORT TEXT can steer a
--     future classifier toward a high-confidence verdict on an innocent
--     listing. The monitored layer is the mitigation: hide_post-only, 24h cap,
--     reversible, appealable, audited, and every auto-hidden listing stays in
--     the human queue ('ai_reviewed') for confirmation.
--
-- Out of scope (recorded, not silent): the classifier producer itself
-- (/api/moderation/analyze does not exist — wiring it is the open follow-up
-- lane); the forum queue (dormant, t_f0901ad6 D5); auto remove/ban (D2).
--
-- Measurement (admin/service-role):
--   tier distribution of open reports:
--     SELECT public.ai_moderation_tier(ai_confidence, ai_recommended_action) AS tier,
--            count(*) FROM public.post_reports
--      WHERE status IN ('pending','ai_reviewed','under_review')
--        AND ai_confidence IS NOT NULL GROUP BY 1;
--   auto-action rate + cap hits (24h):
--     SELECT count(*) FROM public.moderation_actions
--      WHERE source = 'ai_auto_action' AND created_at >= now() - interval '24 hours';

-- D1: the single source for the tier boundaries. Confidence without a
-- recommended action, or a NULL confidence, is not tierable (the caller
-- guards); destructive actions never reach 'auto' (D2).
CREATE OR REPLACE FUNCTION public.ai_moderation_tier(
    p_confidence numeric,
    p_recommended_action text
) RETURNS text
    LANGUAGE sql
    STABLE
    AS $$
    SELECT CASE
        WHEN p_confidence IS NULL THEN NULL::text
        WHEN p_confidence >= 0.95 AND p_recommended_action = 'hide_post' THEN 'auto'
        WHEN p_confidence >= 0.70 THEN 'fast_queue'
        ELSE 'escalate'
    END;
$$;

COMMENT ON FUNCTION public.ai_moderation_tier(numeric, text) IS
    'AI moderation tier boundaries (t_5a4dbb05, single source D1): auto >= 0.95 AND action=hide_post; fast_queue >= 0.70; else escalate. Destructive actions are never auto (D2). NULL confidence -> NULL.';

REVOKE EXECUTE ON FUNCTION public.ai_moderation_tier(numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_moderation_tier(numeric, text) TO service_role;

-- D3: the auto-action source joins the statement-of-reasons vocabulary
-- (20261215110000). Append-only table shape is unchanged: admins/service-role
-- read, the SECURITY DEFINER trigger writes.
ALTER TABLE public.moderation_actions DROP CONSTRAINT IF EXISTS moderation_actions_source_check;
ALTER TABLE public.moderation_actions ADD CONSTRAINT moderation_actions_source_check
    CHECK ((source = ANY (ARRAY['auto_hide_trigger'::text, 'report_resolution'::text, 'admin_listing_action'::text, 'admin_user_action'::text, 'ai_auto_action'::text])));

-- The routing trigger writes the statement row in the SAME statement that
-- creates the report on the insert path (a BEFORE trigger sees NEW.id before
-- the row exists), so the report FK becomes deferrable: the check lands at
-- COMMIT, when the referenced row is visible, and a truly dangling reference
-- still fails the transaction. All other writers (auto_hide AFTER trigger,
-- report_resolution, admin actions) write in separate statements and are
-- unaffected by the deferral.
ALTER TABLE public.moderation_actions DROP CONSTRAINT IF EXISTS moderation_actions_related_report_id_fkey;
ALTER TABLE public.moderation_actions ADD CONSTRAINT moderation_actions_related_report_id_fkey
    FOREIGN KEY (related_report_id) REFERENCES public.post_reports(id)
    ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;

-- The routing trigger. Fires when a verdict (confidence/action pair) lands on
-- a report, then enforces the tier at the choke point: auto = capped + audited
-- hide (D2/D3), fast = 'ai_reviewed' (the severity-ordered admin queue already
-- reads), escalate = 'under_review' WITH the ai_analysis context on the row
-- (D5). Closed reports are untouched (D6).
CREATE OR REPLACE FUNCTION public.route_ai_moderation_verdict()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_tier     text;
    v_cap      constant integer := 20;  -- D3: auto-actions per rolling 24h
    v_auto_24h integer;
BEGIN
    -- Only a verdict transition on an OPEN report routes (D6). UPDATE OF means
    -- this fires when ai_confidence/ai_recommended_action are in the SET list;
    -- the IS DISTINCT FROM guards skip no-op re-sets.
    IF TG_OP = 'UPDATE'
       AND NEW.ai_confidence IS NOT DISTINCT FROM OLD.ai_confidence
       AND NEW.ai_recommended_action IS NOT DISTINCT FROM OLD.ai_recommended_action THEN
        RETURN NEW;
    END IF;
    IF NEW.ai_confidence IS NULL THEN
        RETURN NEW;
    END IF;
    IF NEW.status NOT IN ('pending', 'ai_reviewed', 'under_review') THEN
        RETURN NEW;
    END IF;

    v_tier := public.ai_moderation_tier(NEW.ai_confidence, NEW.ai_recommended_action);

    IF v_tier = 'auto' THEN
        SELECT count(*) INTO v_auto_24h
          FROM public.moderation_actions
         WHERE source = 'ai_auto_action'
           AND created_at >= now() - INTERVAL '24 hours';

        IF v_auto_24h >= v_cap THEN
            -- D3 fail-closed: the classifier rate is capped; the verdict still
            -- reaches a human, and the downgrade marker is the monitoring signal.
            NEW.status := 'ai_reviewed';
            INSERT INTO public.post_activity_logs
                (post_id, actor_id, activity_type, metadata)
            VALUES
                (NEW.post_id, NULL, 'flagged',
                 jsonb_build_object(
                     'ai_tier', 'auto',
                     'ai_auto_downgraded', 'daily_cap_exceeded',
                     'ai_auto_cap_24h', v_cap,
                     'ai_confidence', NEW.ai_confidence,
                     'ai_action', NEW.ai_recommended_action,
                     'triggered_by_report', NEW.id
                 ));
            RETURN NEW;
        END IF;

        -- Transition-guarded hide: only an active post flips; an already-hidden
        -- or deactivated post is a no-op (no statement row). Same guard shape
        -- as auto_hide_reported_listing (20261214140000).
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
                     'ai_tier', 'auto',
                     'auto_ai_hidden', true,
                     'ai_confidence', NEW.ai_confidence,
                     'ai_action', NEW.ai_recommended_action,
                     'ai_severity_score', NEW.ai_severity_score,
                     'triggered_by_report', NEW.id
                 ));

            -- DSA Art. 17 statement-of-reasons (20261215110000 shape): the
            -- automated restriction carries its own user-facing reason, and
            -- names the automated review honestly.
            INSERT INTO public.moderation_actions
                (action_type, source, post_id, actor_id, related_report_id,
                 rule_cited, evidence_category, statement_of_reasons)
            VALUES
                ('listing_hidden', 'ai_auto_action', NEW.post_id, NULL, NEW.id,
                 'Community Guidelines section 5 (What happens when rules break)',
                 'ai classifier verdict',
                 'Your listing was temporarily hidden while our moderators review it. Our automated moderation review flagged it with high confidence; the action is logged for audit. If the review finds no rule was broken, the listing will be restored. You can appeal this decision - see the appeal link in your notification.');
        ELSE
            INSERT INTO public.post_activity_logs
                (post_id, actor_id, activity_type, metadata)
            VALUES
                (NEW.post_id, NULL, 'flagged',
                 jsonb_build_object(
                     'ai_tier', 'auto',
                     'auto_ai_hidden', false,
                     'post_already_inactive', true,
                     'ai_confidence', NEW.ai_confidence,
                     'ai_action', NEW.ai_recommended_action,
                     'triggered_by_report', NEW.id
                 ));
        END IF;

        NEW.status := 'ai_reviewed';
        RETURN NEW;
    END IF;

    IF v_tier = 'fast_queue' THEN
        -- The dormant 'ai_reviewed' vocabulary finally has a producer: the
        -- admin queue (web getPendingReports) already orders these by
        -- ai_severity_score desc.
        NEW.status := 'ai_reviewed';
        INSERT INTO public.post_activity_logs
            (post_id, actor_id, activity_type, metadata)
        VALUES
            (NEW.post_id, NULL, 'flagged',
             jsonb_build_object(
                 'ai_tier', 'fast_queue',
                 'ai_confidence', NEW.ai_confidence,
                 'ai_action', NEW.ai_recommended_action,
                 'ai_severity_score', NEW.ai_severity_score,
                 'triggered_by_report', NEW.id
             ));
        RETURN NEW;
    END IF;

    -- escalate: senior queue WITH context. The context bundle is the row's own
    -- ai_analysis (summary/categories/reasoning) plus the severity and the
    -- recommended action; the log records the escalation event.
    NEW.status := 'under_review';
    INSERT INTO public.post_activity_logs
        (post_id, actor_id, activity_type, metadata)
    VALUES
        (NEW.post_id, NULL, 'flagged',
         jsonb_build_object(
             'ai_tier', 'escalate',
             'ai_confidence', NEW.ai_confidence,
             'ai_action', NEW.ai_recommended_action,
             'ai_severity_score', NEW.ai_severity_score,
             'context', 'ai_analysis bundle on the report row',
             'triggered_by_report', NEW.id
         ));
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.route_ai_moderation_verdict() IS
    'AI moderation tier router (t_5a4dbb05): on a verdict (ai_confidence/ai_recommended_action) landing on an open report, enforces ai_moderation_tier() — auto = capped (20/24h) + audited hide_post-only hide; fast_queue = ai_reviewed; escalate = under_review with the ai_analysis context. Destructive actions never auto-fire (D2); closed reports untouched (D6).';

CREATE TRIGGER route_ai_moderation_verdict
    BEFORE INSERT OR UPDATE OF ai_confidence, ai_recommended_action
    ON public.post_reports
    FOR EACH ROW
    EXECUTE FUNCTION public.route_ai_moderation_verdict();

-- D4: verdict columns are service-role-writable only. F1-phase-1 shape
-- (20261106000000): a column-level REVOKE alone does NOT subtract from a
-- table-level GRANT (privileges are table-ACL union column-ACL), so the
-- table-level UPDATE is revoked and the exact client-updatable columns are
-- granted back — status/moderator resolution only (resolvePostReport is the
-- sole client-role UPDATE path in the estate; the app repos are insert-only,
-- verified 2026-12-15). Everything else — the four verdict columns,
-- reporter_trusted (trigger-stamped, t_f0901ad6), and the identity columns —
-- is fail-closed for client roles. No reporter can self-award (or forge) a
-- high-confidence verdict against another member's listing; the trigger is
-- the authority over the status transition, like the reporter_trusted stamp.
-- The web producer rides the server-only admin client
-- (foodshare-web src/lib/supabase/admin.ts).
REVOKE UPDATE ON public.post_reports FROM PUBLIC, anon, authenticated;
GRANT UPDATE (status, moderator_id, moderator_action, moderator_notes, resolved_at)
    ON public.post_reports TO authenticated;

-- The fast human queue: the admin query (web getPendingReports) filters open
-- statuses and orders ai_severity_score desc, created_at desc. This partial
-- index matches that shape without indexing resolved/dismissed rows.
CREATE INDEX idx_post_reports_ai_queue
    ON public.post_reports (ai_severity_score DESC NULLS FIRST, created_at DESC)
    WHERE status IN ('pending', 'ai_reviewed', 'under_review');

COMMENT ON INDEX public.idx_post_reports_ai_queue IS
    'Fast human queue ordering for AI-tiered reports (t_5a4dbb05): open statuses, severity desc (the web admin queue shape).';

-- Grant hygiene: the tier helper and router are internal; client roles keep no
-- direct EXECUTE (triggers fire regardless of the grant). service_role (the
-- only role that can write verdicts, per the column REVOKE above) keeps both.
REVOKE EXECUTE ON FUNCTION public.route_ai_moderation_verdict() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.route_ai_moderation_verdict() TO service_role;