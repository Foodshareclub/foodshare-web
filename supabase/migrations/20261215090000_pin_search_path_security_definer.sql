-- Migration: pin search_path on 31 client-callable SECURITY DEFINER functions;
--            revoke client EXECUTE on 9 trigger/internal functions with no call sites.
--
-- Audit: t_d83f4277 quarterly role/grant audit (2026-12-15), finding F2.
-- These 31 SECURITY DEFINER functions (baseline 20260128195318) had NO SET
-- search_path; the Sep/Nov lockdown waves pinned EXECUTE grants but never
-- search_path. The Nov 1 bulk re-grant (20261101000000) restored EXECUTE to
-- authenticated on all public routines.
--
-- ── Pin values ──────────────────────────────────────────────────────────────
-- The card's house pattern is `SET search_path = ''` (pinned empty). That is
-- only safe where every reference in the body is schema-qualified: with an
-- empty path an unqualified relation/function name fails to resolve. Bodies
-- were verified against a scratch PG 17 corpus apply (pg_get_functiondef):
--
--   * 3 of 31 bodies are fully qualified  -> pinned '' (strictest; qualified
--     refs bypass search_path entirely, so the pg_temp shadowing vector is
--     fully closed for these).
--       audit_display_name_override_changes (audit.logged_actions)
--       get_user_unread_counts              (public.*)
--       on_email_queued                     (vault./net.)
--
--   * 28 of 31 bodies use unqualified public refs (FROM email_audit_log,
--     UPDATE in_app_notifications, get_edge_function_url(), ...). Pinning
--     these to '' would break them at runtime (verified: unqualified ref +
--     empty path -> `relation ... does not exist`). The move-only guarantee
--     for this card forbids qualifying bodies, so they are pinned 'public'
--     (the dominant house pattern, 311 occurrences): this removes the
--     "$user" component and makes the path explicit/minimal, with zero
--     resolution-behavior change for existing calls.
--
--   Residual (documented, follow-up card): PostgreSQL searches the session's
--   pg_temp FIRST for unqualified names regardless of search_path (verified
--   on PG 17.11: search_path='public' + temp shadow -> temp row wins). Full
--   closure for the 28 requires a body-qualification pass, then re-pin to ''.
--   Practical exploitability is low (PostgREST exposes no DDL to clients, so
--   an attacker cannot plant temp objects in a pooled session), but the pin
--   still closes the "$user"/default-path component and is the house standard.
--
-- ── EXECUTE revocations ─────────────────────────────────────────────────────
-- Revoked from PUBLIC/anon/authenticated (service_role + owner retain EXECUTE;
-- edge functions and pg_cron run as service_role/postgres). Each target was
-- verified to have ZERO client call sites via git grep across
-- supabase/functions, foodshare-web/src, and foodshare-app (database.types.ts
-- hits are generated type declarations, not call sites):
--
--   on_email_queued                 trigger only (email_queue INSERT)
--   email_template_version_trigger  trigger only (email_templates UPDATE)
--   trigger_translate_challenge     trigger only (challenges)
--   trigger_translate_forum_post    trigger only (forum)
--   trigger_translate_post          trigger only (posts)
--   cleanup_old_audit_logs          internal; no cron job, no rpc call site
--   cleanup_old_notifications       internal; no cron job, no rpc call site
--   move_failed_email_to_dlq        trigger only (email_queue UPDATE->failed)
--   audit_display_name_override_changes  trigger only (display_name_overrides)
--
--   audit_display_name_override_changes is beyond the card's enumerated
--   candidates but is the same verified category as email_template_version_trigger
--   (pure trigger function, zero call sites); revoking is safe and consistent.
--
--   mark_digest_notifications_sent is EXCLUDED from revocation: live .rpc()
--   call site at supabase/functions/api-v1-notifications/lib/handlers/index.ts:782.
--
-- Revoking EXECUTE does not break triggers: trigger functions execute in the
-- context of the triggering statement regardless of the caller's EXECUTE grant.
--
-- ── Rollback ───────────────────────────────────────────────────────────────
-- Each block is independent. Per function:
--   ALTER FUNCTION <sig> RESET search_path;                       (pin step)
--   GRANT EXECUTE ON FUNCTION <sig> TO authenticated;             (revoke step)

BEGIN;

-- ── 1. Pin search_path: fully-qualified bodies -> '' ───────────────────────
ALTER FUNCTION public.audit_display_name_override_changes() SET search_path = '';
-- Production recorded 20260215120000 as applied while its earlier broken body
-- never created this function. Recreate the repaired, fully qualified body
-- when it is absent before pinning it, so the migration works on both schemas.
DO $unread_counts$
BEGIN
  IF to_regprocedure('public.get_user_unread_counts(uuid)') IS NULL THEN
    CREATE FUNCTION public.get_user_unread_counts(p_user_id UUID)
    RETURNS TABLE(
      unread_notifications BIGINT,
      unread_messages BIGINT,
      pending_requests BIGINT
    ) AS $body$
      SELECT
        COALESCE((SELECT COUNT(*) FROM public.user_notifications WHERE recipient_id = p_user_id AND is_read = FALSE), 0)::BIGINT,
        COALESCE((SELECT COUNT(*) FROM public.room_participants rp JOIN public.rooms r ON rp.room_id = r.id WHERE (r.sharer = p_user_id OR r.requester = p_user_id) AND rp.profile_id != p_user_id), 0)::BIGINT,
        COALESCE((SELECT COUNT(*) FROM public.rooms WHERE sharer = p_user_id), 0)::BIGINT;
    $body$ LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = '';
    GRANT EXECUTE ON FUNCTION public.get_user_unread_counts(UUID) TO postgres, anon, authenticated, service_role;
  ELSE
    ALTER FUNCTION public.get_user_unread_counts(uuid) SET search_path = '';
  END IF;
END
$unread_counts$;
ALTER FUNCTION public.on_email_queued() SET search_path = '';

-- ── 2. Pin search_path: unqualified-ref bodies -> 'public' ─────────────────
ALTER FUNCTION public.cleanup_old_audit_logs() SET search_path = 'public';
ALTER FUNCTION public.cleanup_old_notifications() SET search_path = 'public';
ALTER FUNCTION public.email_template_version_trigger() SET search_path = 'public';
ALTER FUNCTION public.get_audit_stats(integer) SET search_path = 'public';
ALTER FUNCTION public.get_email_dashboard_stats_v2() SET search_path = 'public';
ALTER FUNCTION public.get_email_provider_health() SET search_path = 'public';
ALTER FUNCTION public.get_email_template(text) SET search_path = 'public';
ALTER FUNCTION public.get_email_template_history(uuid) SET search_path = 'public';
ALTER FUNCTION public.get_or_translate(text,text,text) SET search_path = 'public';
ALTER FUNCTION public.get_pending_digest_notifications(text,integer) SET search_path = 'public';
ALTER FUNCTION public.get_recent_critical_audit_events(integer) SET search_path = 'public';
ALTER FUNCTION public.get_translations_batch(text[],text) SET search_path = 'public';
ALTER FUNCTION public.get_unread_notification_count(uuid) SET search_path = 'public';
ALTER FUNCTION public.get_untranslated_challenges(integer,integer) SET search_path = 'public';
ALTER FUNCTION public.get_untranslated_forum_posts(integer,integer) SET search_path = 'public';
ALTER FUNCTION public.get_untranslated_posts(integer,integer) SET search_path = 'public';
ALTER FUNCTION public.increment_email_provider_stats(text,boolean,integer) SET search_path = 'public';
ALTER FUNCTION public.is_blocked_by_user(uuid,uuid) SET search_path = 'public';
ALTER FUNCTION public.is_user_blocked(uuid,uuid) SET search_path = 'public';
ALTER FUNCTION public.list_email_templates(text) SET search_path = 'public';
ALTER FUNCTION public.mark_all_notifications_read(uuid) SET search_path = 'public';
ALTER FUNCTION public.mark_digest_notifications_sent(uuid[]) SET search_path = 'public';
ALTER FUNCTION public.move_failed_email_to_dlq() SET search_path = 'public';
ALTER FUNCTION public.store_translation(text,text,text,text,numeric) SET search_path = 'public';
ALTER FUNCTION public.trigger_translate_challenge() SET search_path = 'public';
ALTER FUNCTION public.trigger_translate_forum_post() SET search_path = 'public';
ALTER FUNCTION public.trigger_translate_post() SET search_path = 'public';
ALTER FUNCTION public.update_email_provider_delivery_stats(text,text,date) SET search_path = 'public';

-- ── 3. Revoke client EXECUTE on trigger/internal functions (no call sites) ──
REVOKE EXECUTE ON FUNCTION public.audit_display_name_override_changes() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_old_audit_logs() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_old_notifications() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.email_template_version_trigger() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.move_failed_email_to_dlq() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.on_email_queued() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trigger_translate_challenge() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trigger_translate_forum_post() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trigger_translate_post() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Reload PostgREST's schema cache so the changed privileges take
-- effect without a container restart.
NOTIFY pgrst, 'reload schema';
