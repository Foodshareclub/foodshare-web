-- AI kill-switch feature flags (t_e1ef9266).
--
-- Wires finding F-1 of docs/AI_SAFETY_INCIDENT_RUNBOOK_2026-12-18.md ("the
-- flag has no live consumer") — the estate flag system gains two independent
-- kill switches in feature_flags:
--
--   ai_cover_generation_enabled  gates BOTH AI cover-generation primitives
--                                 (generateListingCover / Z.ai and
--                                 generateCoverImage / HuggingFace). The edge
--                                 gates read this row directly — no rollout
--                                 bucketing, no user context: a kill switch
--                                 must be global. Any read failure fails
--                                 CLOSED (generation disabled), so covers
--                                 fall through to the deterministic
--                                 catalog/title-card floor.
--   ai_moderation_enabled         gates the moderation verdict router
--                                 (route_ai_moderation_verdict). Off,
--                                 missing, or expired => the trigger is a
--                                 no-op: verdicts stay in the human queue —
--                                 the same fail-closed direction as the D3
--                                 daily cap.
--
-- Both rows seed enabled=true: deploying this migration changes nothing until
-- an operator flips a row. Kill = UPDATE feature_flags SET enabled=false ...
-- Restore = enabled=true. No DDL, no trigger disable, instant and reversible
-- (runbook lever C5). Scope note: chat/TTS/inference (S1-S3) stay under C1/C2
-- — this card covers cover generation + moderation only.
--
-- The reader helper mirrors the router's own posture: SECURITY DEFINER with a
-- pinned empty search_path, fully-qualified references, fail-closed on a
-- missing or expired row, and no EXECUTE for client roles (triggers fire
-- regardless of the grant, same as route_ai_moderation_verdict).

-- 1. Seed the kill switches. ON CONFLICT DO NOTHING preserves operator state
--    if the corpus is ever reapplied over a live database.
INSERT INTO public.feature_flags
    (flag_key, display_name, description, enabled, rollout_percentage,
     metadata, enabled_at, updated_at)
VALUES
    ('ai_cover_generation_enabled', 'AI cover generation',
     'Kill switch: AI cover generation (Z.ai + HuggingFace primitives). false = every cover falls to the deterministic catalog/title-card floor.',
     true, 100,
     '{"kill_switch": true, "card": "t_e1ef9266", "runbook": "AI_SAFETY_INCIDENT_RUNBOOK_2026-12-18"}'::jsonb,
     now(), now()),
    ('ai_moderation_enabled', 'AI moderation',
     'Kill switch: AI moderation verdict routing. false = verdicts are not auto-routed or auto-enforced; reports stay in the human queue.',
     true, 100,
     '{"kill_switch": true, "card": "t_e1ef9266", "runbook": "AI_SAFETY_INCIDENT_RUNBOOK_2026-12-18"}'::jsonb,
     now(), now())
ON CONFLICT (flag_key) DO NOTHING;

-- 2. Fail-closed flag reader (kill-switch semantics: the row's enabled state
--    is the whole story — no rollout bucketing, no user context).
CREATE OR REPLACE FUNCTION public.ai_feature_enabled(p_flag_key text)
    RETURNS boolean
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
AS $$
DECLARE
    v_enabled boolean;
BEGIN
    SELECT enabled INTO v_enabled
      FROM public.feature_flags
     WHERE flag_key = p_flag_key
       AND (expires_at IS NULL OR expires_at > now());
    -- Fail closed: a missing or expired row means disabled.
    RETURN COALESCE(v_enabled, false);
END;
$$;

COMMENT ON FUNCTION public.ai_feature_enabled(text) IS
    'AI kill-switch reader (t_e1ef9266): enabled state of one feature_flags row, fail-closed on missing/expired rows. The moderation router calls this; edge functions read feature_flags directly with the same semantics (runbook lever C5).';

REVOKE EXECUTE ON FUNCTION public.ai_feature_enabled(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_feature_enabled(text) TO service_role;

-- 3. The routing trigger: verbatim body from 20261215200000 plus the
--    kill-switch guard at the top of the block.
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
    -- Kill switch (t_e1ef9266, runbook F-1): ai_moderation_enabled off,
    -- missing, or expired => no routing. Verdicts still land on the row (the
    -- writer owns them); nothing auto-routes, hides, or logs. Fail closed,
    -- same direction as the D3 daily cap: the human queue keeps everything.
    IF NOT public.ai_feature_enabled('ai_moderation_enabled') THEN
        RETURN NEW;
    END IF;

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
    'AI moderation tier router (t_5a4dbb05): on a verdict (ai_confidence/ai_recommended_action) landing on an open report, enforces ai_moderation_tier() — auto = capped (20/24h) + audited hide_post-only hide; fast_queue = ai_reviewed; escalate = under_review with the ai_analysis context. Destructive actions never auto-fire (D2); closed reports untouched (D6). Kill switch (t_e1ef9266): ai_moderation_enabled off/missing/expired => no-op, verdicts stay in the human queue.';
