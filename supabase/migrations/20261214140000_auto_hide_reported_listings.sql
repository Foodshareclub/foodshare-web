-- t_d593863a: Auto-hide thresholds for reported listings (T&S playbook P1, gap G5).
--
-- Policy (COMMUNITY_GUIDELINES.md / README.md P1): a single report never
-- removes content. A listing is auto-hidden pending human review only at
-- 3+ DISTINCT open reports from TRUSTED accounts; the hide is reversible by
-- an admin (admin-listings reactivate path) and every report stays in the
-- moderation queue regardless.
--
-- Mechanism:
--   * Choke point: an AFTER INSERT trigger on public.post_reports. Verified
--     single write path: web server actions insert directly under RLS
--     (src/app/actions/reports.ts), there is no report-creation RPC, and the
--     trigger covers any future path too.
--   * Trust: reporters must clear public.is_account_old_enough(reporter_id, 24)
--     — the SAME single-source helper the posting trust gate uses
--     (20261214020000_trust_gate_new_accounts.sql). Never duplicated inline.
--   * Open only: reports in terminal status (resolved, dismissed) never count,
--     so a dismissed report can neither trigger nor sustain a hide.
--   * Idempotent + race-safe: the hide UPDATE is guarded by is_active = true,
--     so concurrent trigger firings serialize on the row lock and the second
--     re-check no-ops; the 'hidden' activity log is written only on the
--     actual active→hidden transition.
--   * SECURITY DEFINER with empty search_path (established pattern:
--     notify_new_report, create_listing_transactional). The inserting role
--     never needs UPDATE rights on posts; RLS policies are untouched.
--
-- Privacy: the activity log carries counts and the triggering report id —
-- never reporter identities (the reported party must not learn who reported).
--
-- Deliberately NOT here (recorded in the playbook): risk-scored queue
-- ordering and classifier-flag hides (t_6f3c402b design lane), report
-- rate-limiting (check_rate_limit is not wired to the report insert path),
-- and auto-restore on dismissal — pending review means a human decides.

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
    END IF;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.auto_hide_reported_listing() IS
    'T&S P1 auto-hide (t_d593863a): hides an active listing once 3+ distinct open reports from trusted (>=24h) accounts exist; reversible by admins; logs the transition without reporter identities.';

DROP TRIGGER IF EXISTS on_post_report_created_auto_hide ON public.post_reports;
CREATE TRIGGER on_post_report_created_auto_hide
    AFTER INSERT ON public.post_reports
    FOR EACH ROW
    EXECUTE FUNCTION public.auto_hide_reported_listing();
