-- t_9a2157dc: AI-Act Art. 50 + DSA Art. 17 — deliver the transparency notice
-- to the affected member.
--
-- The statement-of-reasons store (moderation_actions, 20261215110000) records
-- why every enforcement action happened, and its RLS comment names the missing
-- leg: "the enforcement notification carries the statement (DSA Art. 17
-- delivery is the notification lane's job, open G3 item)". The owner-facing
-- surfaces (/my-posts, /user-listings) already show the owner their inactive
-- listings (posts_select_policy owner branch), but an AI-assisted or otherwise
-- auto-hidden listing renders as a bare "Inactive" badge with no reason and no
-- remedy path — the member cannot tell their own hide from a moderation
-- action, and the appeal flow (/appeal, 20261214150000) is never offered.
--
-- This migration is the read leg of that delivery: an owner-scoped RPC the
-- listing surfaces call for their own inactive posts. The web notice component
-- renders the statement bundle (statement, rule cited, evidence category) with
-- a human-review appeal link into the EXISTING /appeal flow. The notification
-- lane (push/email delivery of the same statement) stays open under G3 and is
-- NOT built here.
--
-- Design decisions (recorded here and in docs/LISTING_MODERATION_NOTICES_2026-12-16.md):
--   D1  Owner-only, fail-closed, no error oracle. The function is SECURITY
--       DEFINER (house pattern, 20261215090000: pinned empty search_path,
--       fully-qualified references), so RLS never sees the call — the ownership
--       check is explicit inside (posts.profile_id = auth.uid()), exactly the
--       shape of get_post_exact_location (20261101001000). A post the caller
--       does not own yields no row and no error: probing for someone else's
--       moderation history must not be distinguishable from an empty result.
--   D2  Latest action wins, restrictions only. A post can carry several
--       moderation_actions rows (hidden -> reactivated -> hidden). The notice
--       describes the CURRENT state: the latest row per post, and only when it
--       is a restriction (listing_hidden, listing_removed). A post whose latest
--       action is listing_reactivated gets no notice — the state is restored,
--       there is nothing to appeal.
--   D3  ai_assisted is the AI-Act Art. 50 hook: source='ai_auto_action' (the
--       tiering trigger, 20261215200000). The count-based auto_hide_trigger
--       path (20261214140000) is automated but not AI; the notice still shows
--       (DSA Art. 17 covers automated means), the AI disclosure line does not
--       fire. The flag is computed here so the two surfaces never diverge.
--   D4  The statement text itself passes through as stored. statement_of_reasons
--       is English today (column comment, 20261215110000: "translation happens
--       at notice-render (follow-up)"); localizing STORED text is the recorded
--       remainder, not this card's scope. The fixed notice copy is localized
--       in the web repo (ModerationNotice namespace, all 21 locales).
--   D5  No new write surface. The function reads moderation_actions (append-only,
--       admin-gated) and posts (owner branch); it writes nothing. EXECUTE is
--       revoked from PUBLIC and anon, granted to authenticated (owner-checked
--       inside) and service_role (admin tooling).
--
-- Out of scope (recorded, not silent): the notification lane (push/email
-- delivery of the statement — open G3 item); localizing stored statement text;
-- the appeal decision-queue UI (open G3 item); the classifier producer
-- (AI_MODERATION_TIERING open lane — no AI verdict exists in prod today, so
-- the notice renders for the human/admin sources that DO fire, and for
-- ai_auto_action the moment a producer lands).

CREATE OR REPLACE FUNCTION public.get_listing_moderation_notices(p_post_ids bigint[])
RETURNS TABLE(
    post_id bigint,
    action_id uuid,
    action_type text,
    source text,
    ai_assisted boolean,
    statement_of_reasons text,
    rule_cited text,
    evidence_category text,
    acted_at timestamptz
)
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
    BEGIN
      -- D1: explicit ownership check — SECURITY DEFINER bypasses RLS, so the
      -- owner branch is enforced here, not by policy. Unowned/unknown ids
      -- yield no row (fail-closed, no error oracle).
      RETURN QUERY
      WITH owned AS (
          SELECT p.id
            FROM public.posts p
           WHERE p.id = ANY (p_post_ids)
             AND p.profile_id = auth.uid()
      ),
      latest AS (
          -- D2: the most recent action per owned post. id breaks created_at
          -- ties deterministically (same-statement writes).
          SELECT DISTINCT ON (ma.post_id)
                 ma.post_id, ma.id, ma.action_type, ma.source,
                 ma.statement_of_reasons, ma.rule_cited, ma.evidence_category,
                 ma.created_at
            FROM public.moderation_actions ma
            JOIN owned o ON o.id = ma.post_id
           ORDER BY ma.post_id, ma.created_at DESC, ma.id DESC
      )
      SELECT l.post_id,
             l.id,
             l.action_type,
             l.source,
             -- D3: AI-Act Art. 50 hook — the tiering auto-action source only.
             (l.source = 'ai_auto_action'),
             l.statement_of_reasons,
             l.rule_cited,
             l.evidence_category,
             l.created_at
        FROM latest l
       -- D2: the notice describes the current restriction state.
       WHERE l.action_type IN ('listing_hidden', 'listing_removed');
    END;
$$;

COMMENT ON FUNCTION public.get_listing_moderation_notices(bigint[]) IS
    'Owner-scoped DSA Art. 17 / AI-Act Art. 50 transparency notices (t_9a2157dc): the latest moderation_actions restriction (listing_hidden/listing_removed) per owned post, with the statement bundle and the ai_assisted flag. Fail-closed for non-owners (no row, no error). The web notice lane renders it with an appeal link into /appeal.';

REVOKE ALL ON FUNCTION public.get_listing_moderation_notices(bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_listing_moderation_notices(bigint[]) TO authenticated, service_role;