-- t_248cc887: Unsafe-food takedown fast path (T&S Playbook, foodsafety wave).
-- Re-based from t_eb3aff75 branch commit 9c919baa (was 20261217040000, which
-- collided with 20261217040000_posts_foodsafety_fields.sql on main). Function
-- body rebuilt on top of main's latest definer
-- (20261215110000_moderation_actions.sql) so the DSA statement-of-reasons
-- moderation_actions INSERT is preserved; the branch's fast-path delta is
-- re-applied verbatim. Idempotent CREATE OR REPLACE: safe to re-apply over
-- prod's hand-applied body (prod reconciliation leg of this card).
--
-- Policy: unsafe food is stakes-gated above general content. A single
-- high-risk safety_concern report from a trusted account auto-hides the
-- listing pending human review. The hide is reversible (admin-listings
-- reactivate), audited (post_activity_logs 'hidden'), and the report stays in
-- the moderation queue regardless — a human still decides the outcome.
-- hide_post is within the human-in-the-loop auto-action whitelist
-- (20261215200000_ai_moderation_tiering.sql); ban/remove/warn never fire.
--
-- Why single-report (vs the general 3+ rule): a high-severity safety_concern
-- (spoiled/contaminated food, undisclosed allergen) is a food-safety
-- emergency; waiting for 3 reports delays protective action. Abuse is bounded
-- by: a trusted-reporter requirement (is_account_old_enough 24h — the same
-- single-source helper the general rule and posting trust gate use), a high
-- severity threshold, reversibility, the audit log, and mandatory review.
--
-- Fail-closed: NULL ai_severity_score, an untrusted reporter, a non-safety
-- reason, or an already-hidden/deactivated post never fire the fast path.
--
-- Open remainder (Playbook): risk-scored queue ordering (get_moderation_queue
-- reordering) stays in the t_6f3c402b design lane; the severity threshold (80)
-- is a conservative default pending a prevalence census.

CREATE OR REPLACE FUNCTION public.auto_hide_reported_listing()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_threshold constant integer := 3;
    v_safety_severity constant integer := 80;
    v_trusted_count integer;
BEGIN
    -- Safety fast path: a single high-risk safety_concern report from a
    -- trusted account hides the listing pending review. Transition-guarded
    -- (only an active post flips); audited with the fast-path marker.
    IF NEW.reason = 'safety_concern'
       AND COALESCE(NEW.ai_severity_score, 0) >= v_safety_severity
       AND public.is_account_old_enough(NEW.reporter_id, 24) THEN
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
                     'fast_path', 'safety_concern',
                     'ai_severity_score', NEW.ai_severity_score,
                     'triggered_by_report', NEW.id
                 ));
        END IF;

        RETURN NEW;
    END IF;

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
