-- Image blocklist seeding, sweep, and appeal-resolution lever (t_cbc1e0d8).
--
-- Completes the pre-publish image blocklist gate shipped by 20261215150000
-- (t_f96d93bf): that migration built the mechanism with an empty list
-- ("blocklist — seeded by card t_cbc1e0d8"). This migration supplies the
-- missing half:
--
--   1. SEED — seed_image_blocklist_from_moderation_actions() inserts the
--      perceptual hashes of REMOVED violating content into
--      blocked_image_hashes, so re-uploads of the same image are blocked at
--      the write path (the trigger + RPC gate evaluate on the next write).
--      Source of truth: moderation_actions rows with
--      action_type = 'listing_removed' (a confirmed removal; the DSA
--      statement-of-reasons store, t_3ed4dafc). Interim
--      'listing_hidden' actions (auto-hide at 3 reports, AI tier auto-hide)
--      are provisional pending review and are NOT seeded — hashing
--      unconfirmed content would block innocent re-uploads; when a hidden
--      listing is later removed, the weekly sync picks the hash up then.
--      Join path: moderation_actions.post_id -> posts.images ->
--      listing_image_hashes (upload-time capture). A removed post that was
--      hard-deleted keeps its moderation_actions row (post_id SET NULL,
--      G7 audit-trail rule) but loses the hash attribution — a known,
--      recorded limitation; the row itself is out of the join by post_id
--      IS NOT NULL.
--
--   2. SWEEP — sweep_listings_against_image_blocklist() deactivates
--      (is_active = false, never deletes) listings that are still active and
--      whose captured images match a seeded hash: the trigger only fires on
--      writes, so pre-seed listings need a one-time (and weekly) sweep. The
--      transition mirrors auto_hide_reported_listing exactly: transition-
--      guarded UPDATE (active only), 'hidden' activity log, and a DSA
--      statement-of-reasons row under a new source 'blocklist_sweep' — which
--      get_listing_moderation_notices (t_9a2157dc) surfaces to the owner on
--      /my-posts with the pre-filled /appeal link, closing the false-positive
--      path end to end.
--
--   3. APPEAL RESOLUTION — blocked_image_hashes.active is the soft-disable
--      lever: an upheld appeal deactivates the offending hash (audit row
--      preserved; admin SELECT/UPDATE policies mirror the appeals table,
--      20261214150000). images_hit_blocklist() matches ACTIVE rows only.
--      INSERT/DELETE stay service-role-only (REVOKE unchanged); the seed and
--      sweep are SECURITY DEFINER, EXECUTE revoked from client roles.
--
--   4. SYNC + SCHEDULE — sync_image_blocklist() runs seed then sweep and
--      returns the audit payload (cron.job_run_details records it); scheduled
--      weekly (house idiom, cf. purge_smoke_test_listings). The migration
--      also runs both once at apply time (idempotent) so the gate is live on
--      deploy.
--
-- Census (prod, read-only, 2026-12-18, counts only): moderation_actions
-- 0 rows; listing_image_hashes 0 rows (capture is upload-time; no image
-- posts since the gate deploy); blocked_image_hashes 0 rows; seedable set
-- 0; sweep blast radius 0 active posts. The enforcement set is empty today —
-- the mechanism ships armed, and the weekly sync keeps it current as
-- moderation actions accumulate.
--
-- Privacy review: docs/IMAGE_BLOCKLIST_SEED_PRIVACY_2026-12-18.md (backend
-- docs/). Hashes are irreversible perceptual digests, never image bytes; no
-- reporter identities enter any row; reasons carry the original action's
-- rule citation.

-- =============================================================================
-- 1. blocked_image_hashes: appeal-resolution lever + provenance
-- =============================================================================

ALTER TABLE public.blocked_image_hashes
    ADD COLUMN active boolean NOT NULL DEFAULT true,
    ADD COLUMN added_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.blocked_image_hashes.active IS
    'Appeal-resolution lever (t_cbc1e0d8): an upheld appeal deactivates the hash (audit row preserved); images_hit_blocklist() matches ACTIVE rows only. Admin UPDATE under RLS; service-role seeding writes true.';
COMMENT ON COLUMN public.blocked_image_hashes.added_by IS
    'Moderator who manually added/deactivated the hash, ON DELETE SET NULL (G7 audit-trail rule). NULL for automated seeds (source names the moderation_actions row).';

-- Admin management surface, mirroring the appeals table (20261214150000):
-- admins SELECT + UPDATE (the appeal-decision workflow), no client INSERT —
-- seeding is service-role/SECURITY DEFINER only. The gate reads inside the
-- SECURITY DEFINER function and is unaffected by these policies.
CREATE POLICY "Admins can view blocked image hashes"
    ON public.blocked_image_hashes FOR SELECT TO authenticated
    USING (public.is_admin());

CREATE POLICY "Admins can update blocked image hashes"
    ON public.blocked_image_hashes FOR UPDATE TO authenticated
    USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Add exactly SELECT + UPDATE to the 20261215150000 REVOKE ALL baseline;
-- INSERT/DELETE/TRUNCATE stay revoked for client roles.
GRANT SELECT, UPDATE ON public.blocked_image_hashes TO authenticated;

-- =============================================================================
-- 2. Gate: match ACTIVE blocklist rows only (single source of truth)
-- =============================================================================
-- Body verbatim from 20261215150000 plus the active filter.

CREATE OR REPLACE FUNCTION public.images_hit_blocklist(p_image_urls text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM unnest(COALESCE(p_image_urls, '{}'::text[])) AS u(url)
        JOIN public.listing_image_hashes h ON h.image_url = u.url
        JOIN public.blocked_image_hashes b
          ON public.phash_hamming(h.phash, b.phash) <= 5
        WHERE b.active
    );
$$;

-- =============================================================================
-- 3. moderation_actions: new source member for the sweep's DSA rows
-- =============================================================================
-- Additive extension of the CURRENT constraint (prod ground truth, 5 members
-- incl. ai_auto_action from 20261215200000) + 'blocklist_sweep'.

ALTER TABLE public.moderation_actions DROP CONSTRAINT moderation_actions_source_check;
ALTER TABLE public.moderation_actions ADD CONSTRAINT moderation_actions_source_check
    CHECK ((source = ANY (ARRAY['auto_hide_trigger'::text, 'report_resolution'::text, 'admin_listing_action'::text, 'admin_user_action'::text, 'ai_auto_action'::text, 'blocklist_sweep'::text])));

-- =============================================================================
-- 4. Seed: hashes of removed violating content
-- =============================================================================

CREATE OR REPLACE FUNCTION public.seed_image_blocklist_from_moderation_actions()
RETURNS char(16)[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_added char(16)[];
BEGIN
    -- One hash per captured image of every listing_removed post. DISTINCT ON
    -- keeps the EARLIEST removal per hash as the reason/source of record
    -- (deterministic tie-break by id); ON CONFLICT keeps the seed idempotent
    -- across weekly replays and out-of-band rows. Returns the inserted hashes
    -- so cron.job_run_details is the audit trail.
    WITH ins AS (
        INSERT INTO public.blocked_image_hashes (phash, reason, source, added_by)
        SELECT DISTINCT ON (h.phash)
               h.phash,
               ma.rule_cited,
               'moderation_actions:' || ma.id::text,
               NULL::uuid
          FROM public.moderation_actions ma
          JOIN public.posts p ON p.id = ma.post_id
          JOIN LATERAL unnest(p.images) AS u(url) ON TRUE
          JOIN public.listing_image_hashes h ON h.image_url = u.url
         WHERE ma.action_type = 'listing_removed'
           AND ma.post_id IS NOT NULL
         ORDER BY h.phash, ma.created_at ASC, ma.id ASC
        ON CONFLICT (phash) DO NOTHING
        RETURNING phash
    )
    SELECT array_agg(phash) INTO v_added FROM ins;
    RETURN coalesce(v_added, ARRAY[]::char(16)[]);
END;
$$;

COMMENT ON FUNCTION public.seed_image_blocklist_from_moderation_actions() IS
    'Seed the image blocklist from confirmed removals (t_cbc1e0d8): inserts the dHashes of listing_image_hashes captured for posts with a moderation_actions listing_removed row (post_id NOT NULL — hard-deleted posts lose attribution, recorded limitation). Interim listing_hidden actions are NOT seeded (provisional). Idempotent (ON CONFLICT DO NOTHING); returns the inserted hashes for the cron audit record.';

-- =============================================================================
-- 5. Sweep: deactivate still-active listings that match the blocklist
-- =============================================================================

CREATE OR REPLACE FUNCTION public.sweep_listings_against_image_blocklist()
RETURNS bigint[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_ids bigint[];
BEGIN
    -- The trigger only fires on writes; pre-seed listings matching the
    -- blocklist are deactivated here. Transition mirrors
    -- auto_hide_reported_listing: active-only UPDATE (never deletes),
    -- 'hidden' activity log, DSA statement row under source 'blocklist_sweep'
    -- (surfaces on /my-posts with the pre-filled /appeal link).
    WITH hit AS (
        SELECT DISTINCT p.id
          FROM public.posts p
          JOIN LATERAL unnest(p.images) AS u(url) ON TRUE
          JOIN public.listing_image_hashes h ON h.image_url = u.url
          JOIN public.blocked_image_hashes b
            ON public.phash_hamming(h.phash, b.phash) <= 5
         WHERE p.is_active = true
           AND b.active = true
    ),
    d AS (
        UPDATE public.posts p
           SET is_active = false,
               updated_at = now()
          FROM hit
         WHERE p.id = hit.id
           AND p.is_active = true
        RETURNING p.id
    )
    SELECT array_agg(id) INTO v_ids FROM d;

    IF v_ids IS NOT NULL THEN
        INSERT INTO public.post_activity_logs
            (post_id, actor_id, activity_type, metadata)
        SELECT uid, NULL, 'hidden',
               jsonb_build_object('blocklist_sweep', true)
          FROM unnest(v_ids) AS uid;

        INSERT INTO public.moderation_actions
            (action_type, source, post_id, actor_id, rule_cited,
             evidence_category, statement_of_reasons)
        SELECT 'listing_hidden', 'blocklist_sweep', uid, NULL, NULL,
               'perceptual image hash match',
               'Your listing was hidden because one or more of its images match content that was removed for violating our community guidelines. If you believe this is a mistake, you can appeal this decision - see the appeal link in your notification.'
          FROM unnest(v_ids) AS uid;
    END IF;

    RETURN coalesce(v_ids, ARRAY[]::bigint[]);
END;
$$;

COMMENT ON FUNCTION public.sweep_listings_against_image_blocklist() IS
    'Deactivate (never delete) still-active listings whose captured images match an ACTIVE blocklist hash (Hamming <=5) — the trigger only fires on writes, so pre-seed listings need this sweep. Mirrors auto_hide: transition-guarded UPDATE, hidden activity log, DSA statement row under source blocklist_sweep. Returns the deactivated post ids for the cron audit record.';

-- =============================================================================
-- 6. Sync orchestrator + weekly schedule
-- =============================================================================

CREATE OR REPLACE FUNCTION public.sync_image_blocklist()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_seeded char(16)[];
    v_swept bigint[];
BEGIN
    -- Seed first: a hash confirmed this week sweeps matching legacy listings
    -- in the same run.
    v_seeded := public.seed_image_blocklist_from_moderation_actions();
    v_swept := public.sweep_listings_against_image_blocklist();
    RETURN jsonb_build_object(
        'seeded', coalesce(array_length(v_seeded, 1), 0),
        'seeded_hashes', v_seeded,
        'swept', coalesce(array_length(v_swept, 1), 0),
        'swept_post_ids', v_swept
    );
END;
$$;

COMMENT ON FUNCTION public.sync_image_blocklist() IS
    'Weekly image-blocklist sync (t_cbc1e0d8): seed from new listing_removed actions, then sweep matching active listings; returns {seeded, seeded_hashes, swept, swept_post_ids} for the cron audit record. Run weekly via pg_cron: cron.schedule(''sync-image-blocklist'', ''0 5 * * 0'', ''SELECT public.sync_image_blocklist()'').';

REVOKE EXECUTE ON FUNCTION public.seed_image_blocklist_from_moderation_actions() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sweep_listings_against_image_blocklist() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sync_image_blocklist() FROM PUBLIC, anon, authenticated;

-- Idempotent schedule (house idiom, cf. purge_smoke_test_listings): unschedule
-- any job already carrying the name, then schedule — safe to apply over its
-- own result. Sunday 05:00 UTC is a quiet slot (Sundays carry 03:00, 04:30).
DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'sync-image-blocklist'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'sync-image-blocklist',
            '0 5 * * 0',
            $cron$SELECT public.sync_image_blocklist();$cron$
        );
    END IF;
END;
$$;

-- One-time backfill at apply time (census: 0/0 today; idempotent on replay).
SELECT public.seed_image_blocklist_from_moderation_actions();
SELECT public.sweep_listings_against_image_blocklist();
