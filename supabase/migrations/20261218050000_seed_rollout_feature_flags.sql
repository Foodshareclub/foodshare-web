-- Seed the six rollout feature flags (t_d21ead3f).
--
-- Wires finding F-1 of docs/KILL_SWITCH_COVERAGE_MATRIX_2026-12-18.md: the
-- migration corpus seeded only the two AI kill-switch rows (20261218040000),
-- while production serves eight flags. A fresh database built from the corpus
-- lacked the six rollout rows: get_user_feature_flags omitted them and
-- clients fell back to compiled-in defaults — a silent drift surface.
--
-- Values are the CURRENT production state, probed 2026-12-18 through the
-- supabase_admin lane (SELECT flag_key, display_name, description, enabled,
-- rollout_percentage, target_segments, config, metadata, expires_at,
-- enabled_at FROM feature_flags):
--
--   challenges             enabled, 100%
--   achievements           enabled, 100%
--   free_premium_trial     enabled, 100%
--   realtime_messaging     enabled, 100%
--   new_feed_algorithm     disabled, 50% rollout
--   premium_subscription   disabled,  0% rollout
--
-- ON CONFLICT (flag_key) DO NOTHING preserves operator state on reapply: a
-- live database keeps its rows (and any operator edits) untouched; the seed
-- only fills a fresh database. enabled_at is seeded now() on the enabled rows
-- (an operational timestamp; prod's free_premium_trial row carries its own
-- historical value, preserved there by the conflict clause). metadata stays
-- '{}' exactly as prod carries it; provenance lives in this header.
--
-- The two AI kill switches (ai_cover_generation_enabled,
-- ai_moderation_enabled) are seeded by 20261218040000 and are NOT restated
-- here. Contract: supabase/tests/feature_flags_seed_contract.sql.

INSERT INTO public.feature_flags
    (flag_key, display_name, description, enabled, rollout_percentage,
     target_segments, config, metadata, enabled_at, updated_at)
VALUES
    ('achievements', 'Achievements',
     'Badges and achievements for milestones',
     true, 100, '{}'::text[], '{}'::jsonb, '{}'::jsonb, now(), now()),
    ('challenges', 'Challenges',
     'Community food sharing challenges',
     true, 100, '{}'::text[], '{}'::jsonb, '{}'::jsonb, now(), now()),
    ('free_premium_trial', 'Free Premium Trial',
     'Temporarily unlock map and challenges for all users without requiring premium subscription',
     true, 100, '{}'::text[], '{}'::jsonb, '{}'::jsonb, now(), now()),
    ('new_feed_algorithm', 'New Feed Algorithm',
     'Personalized feed based on user preferences and location',
     false, 50, '{}'::text[], '{}'::jsonb, '{}'::jsonb, NULL, now()),
    ('premium_subscription', 'Premium Subscription',
     'Premium tier with enhanced features',
     false, 0, '{}'::text[], '{}'::jsonb, '{}'::jsonb, NULL, now()),
    ('realtime_messaging', 'Real-time Messaging',
     'Instant message delivery with typing indicators',
     true, 100, '{}'::text[], '{}'::jsonb, '{}'::jsonb, now(), now())
ON CONFLICT (flag_key) DO NOTHING;