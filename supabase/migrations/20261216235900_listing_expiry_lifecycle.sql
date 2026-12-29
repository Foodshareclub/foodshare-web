-- t_b4e78ae8: expiry-aware listing lifecycle (auto-hide + author prompt at use-by).
--
-- posts.expires_at (added 20260912011205, "Optional expiry supplied by the
-- listing author") was write-only: no read surface filtered on it, and nothing
-- told the author when a listing passed its use-by. This migration makes the
-- column load-bearing on three fronts:
--
--   1. Auto-hide — a RESTRICTIVE SELECT policy hides expired listings from
--      every non-owner read surface. All estate reads are invoker-permission
--      (get_nearby_posts RPCs, the security_invoker posts_with_location view,
--      direct PostgREST), so one policy covers web + app + everything else.
--      Owners still see their own expired listings so they can renew or
--      remove them; the service role bypasses RLS for admin/moderation.
--   2. Author prompt — a daily pg_cron sweep notifies the author of each
--      expired active listing exactly once, via user_notifications type
--      'post_expiring' (an existing CHECK-constraint value — no enum
--      migration). The listing_expiry_notifications ledger is the race-safe
--      dedupe gate (house pattern: 20261215230000 exchange review reveal):
--      a notification is sent only when its ledger row was actually inserted.
--   3. No stale safety info — an expired listing is INVISIBLE to non-owners,
--      not merely badged: it can never be presented as available for pickup.
--
-- Pure-SQL sweep = pg_cron-direct per the 20261215230000 precedent (no edge
-- function, no job-worker leg). Idempotent: CREATE TABLE IF NOT EXISTS /
-- CREATE OR REPLACE / DROP POLICY IF EXISTS; cron uses the unschedule-by-
-- jobname idiom (20261120010000).

-- ---------------------------------------------------------------------------
-- 1. Auto-hide expired listings from non-owners.
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS posts_expired_hidden ON public.posts;
CREATE POLICY posts_expired_hidden ON public.posts
  AS RESTRICTIVE
  FOR SELECT
  USING (
    expires_at IS NULL
    OR expires_at > now()
    OR profile_id = auth.uid()
  );

COMMENT ON POLICY posts_expired_hidden ON public.posts IS 't_b4e78ae8: expired listings (expires_at <= now()) are hidden from every non-owner read surface; the author keeps access to renew or remove. RESTRICTIVE so it ANDs with posts_select_policy instead of replacing it.';

-- ---------------------------------------------------------------------------
-- 2. Sent-state ledger: one row per notified listing (PK = dedupe gate).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.listing_expiry_notifications (
    post_id bigint NOT NULL,
    recipient_id uuid NOT NULL,
    notified_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT listing_expiry_notifications_pkey PRIMARY KEY (post_id),
    CONSTRAINT listing_expiry_notifications_post_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE,
    CONSTRAINT listing_expiry_notifications_recipient_fkey FOREIGN KEY (recipient_id) REFERENCES public.profiles(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.listing_expiry_notifications IS 'Sent-state ledger for listing-expiry author prompts: one row per notified listing, written only by sweep_listing_expiry_notifications(). The PK is the race-safe dedupe gate — a notification is only sent when its ledger row was actually inserted.';

-- RLS on, zero policies: default-deny for anon/authenticated (the
-- exchange_review_notifications shape, 20261215230000). Default privileges
-- hand client roles every privilege on new public tables, so revoke explicitly.
ALTER TABLE public.listing_expiry_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.listing_expiry_notifications FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Daily sweep: prompt authors of expired active listings, once each.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.sweep_listing_expiry_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_rec record;
    v_sent integer := 0;
BEGIN
    FOR v_rec IN
        SELECT p.id, p.profile_id
        FROM public.posts p
        WHERE p.is_active = true
          AND p.expires_at IS NOT NULL
          AND p.expires_at <= now()
          AND NOT EXISTS (
              SELECT 1 FROM public.listing_expiry_notifications l
              WHERE l.post_id = p.id
          )
        ORDER BY p.expires_at
        LIMIT 500
    LOOP
        -- The ledger row IS the "already notified?" gate: unique PK, so
        -- concurrent sweeps serialise and only the winner sends.
        INSERT INTO public.listing_expiry_notifications (post_id, recipient_id)
        VALUES (v_rec.id, v_rec.profile_id)
        ON CONFLICT (post_id) DO NOTHING;
        IF FOUND THEN
            INSERT INTO public.user_notifications (
                recipient_id, type, title, body, post_id, data
            ) VALUES (
                v_rec.profile_id,
                'post_expiring',
                'Your listing is past its use-by date',
                'Expired listings are hidden from the feed. Renew your listing, or remove it if the food is no longer safe to share.',
                v_rec.id,
                jsonb_build_object('listing_expiry', true, 'post_id', v_rec.id)
            );
            v_sent := v_sent + 1;
        END IF;
    END LOOP;
    RETURN v_sent;
END;
$$;

COMMENT ON FUNCTION public.sweep_listing_expiry_notifications() IS 'Notifies authors of expired active listings once each, via the listing_expiry_notifications ledger (PK = dedupe gate). Called by the daily cron sweep; never by clients (EXECUTE revoked).';

REVOKE ALL ON FUNCTION public.sweep_listing_expiry_notifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_listing_expiry_notifications() TO postgres, service_role;

-- ---------------------------------------------------------------------------
-- 4. Daily cron (unschedule-by-jobname idiom, 20261120010000).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    r record;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        BEGIN
            FOR r IN SELECT jobid FROM cron.job WHERE jobname = 'listing-expiry-sweep' LOOP
                PERFORM cron.unschedule(r.jobid);
            END LOOP;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;

        PERFORM cron.schedule(
            'listing-expiry-sweep',
            '35 4 * * *',
            'SELECT public.sweep_listing_expiry_notifications();'
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron scheduling skipped: %', SQLERRM;
END;
$$;