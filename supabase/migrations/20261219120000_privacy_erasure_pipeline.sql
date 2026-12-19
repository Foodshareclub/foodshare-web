-- t_3498002b: GDPR Art. 17 erasure pipeline — per-table delete/anonymise with
-- legal-hold exceptions, erasure receipts, and the G7 FK alignment that makes
-- account erasure actually completable.
--
-- The defect this closes (measured against the live catalog, 2026-12-19):
--
--   1. NO ACTION FKs on user-reference columns BLOCK deleteUser entirely.
--      deleteAccount (api-v1-profile) sweeps storage then calls
--      auth.admin.deleteUser(); any NO ACTION reference to the dying
--      auth.users/profiles row aborts the whole deletion with an FK
--      violation. Found on: admin_audit_log.admin_id, feature_flags.created_by,
--      email_templates.created_by/updated_by, email_template_versions.changed_by,
--      translation_change_log.changed_by, translation_usage_analytics.user_id,
--      translation_sync_status.user_id, audience_segments.created_by,
--      email_automation_flows.created_by, newsletter_campaigns.created_by,
--      post_reports.moderator_id, user_roles.granted_by.
--      => Every user with translation telemetry was un-erasable; so was every
--      admin who ever created a feature flag, template, or campaign.
--
--   2. Eight user-identifier surfaces carry NO FK at all — they orphan after
--      account deletion instead of erasing: user_events (+13 partitions),
--      oauth_signup_context, chat_flood_counters, analytics_user_activity,
--      telegram_user_activity, email_bounce_events, newsletter_subscribers,
--      households.created_by.
--
-- Design (house pattern: 20261214030000 purge_orphaned_activity_logs +
-- 20261215090000 search-path pinning):
--
--   * FK alignment first: the eleven NO ACTION constraints become
--     ON DELETE SET NULL (DROP NOT NULL where the column was NOT NULL). This
--     is the G7 audit-trail rule (20261214040000_account_erasure_cascade:
--     "security trails stay SET NULL by design — legitimate-interest basis")
--     applied to the columns it missed. Retained trails survive erasure with
--     the identifier nulled; nothing blocks deleteUser any more.
--   * privacy_erasure_registry — the per-table contract as DATA: every
--     user-identifier surface classified delete / anonymize / note, with the
--     rationale measured from pg_constraint at authoring time. Amendable
--     without code archaeology.
--   * erase_user_data(p_profile_id, p_request_id) — SECURITY DEFINER driver:
--     account-level legal hold => refuse (status held, receipt still issued);
--     table-level holds => skip that table (recorded retained_hold); else
--     execute the registry (DELETE / UPDATE col=NULL) and tombstone the
--     profile row when it still exists (deleted_at + PII columns anonymised;
--     NOT NULL operational columns are a recorded remainder). Atomic: any
--     statement failure aborts the whole erasure — a half-erasure with a
--     completion receipt is the one outcome this pipeline must never produce.
--   * privacy_erasure_requests / process_privacy_erasure_queue — the job:
--     request_account_erasure() queues (idempotent on pending), pg_cron
--     drains daily. Failed requests record the error and stay for retry;
--     held requests park with their receipt (re-request after release).
--   * privacy_erasure_receipts — one receipt per erasure: per-table counts,
--     holds, notes. The receipt IS the Art. 17(3)-style audit record;
--     pg_cron also records the returned jsonb in cron.job_run_details.
--
-- Return shape note: house pattern says destructive functions return deleted
-- ids for cron.job_run_details audit. Erasure deletes can span thousands of
-- rows (user_events partitions); the receipt jsonb (counts + status + holds)
-- is the audit payload instead — full ids would bloat job_run_details without
-- adding forensic value the receipt lacks.
--
-- Out of scope (registry note rows carry the rationale): telegram/whatsapp
-- bot keyspaces (no profile-uuid mapping in the DB), suppression lists and
-- newsletter_subscribers (consent lane t_1d8ea7b9), aggregate rollups (no
-- per-user identifiers — see the DPA note in docs/compliance/gdpr/).

-- ============================================================================
-- 1. G7 FK alignment: NO ACTION -> SET NULL on the erasure blockers
-- ============================================================================

-- admin-created security trail (was NOT NULL NO ACTION -> blocked admin erasure)
ALTER TABLE public.admin_audit_log DROP CONSTRAINT IF EXISTS admin_audit_log_admin_id_fkey;
ALTER TABLE public.admin_audit_log ALTER COLUMN admin_id DROP NOT NULL;
ALTER TABLE public.admin_audit_log ADD CONSTRAINT admin_audit_log_admin_id_fkey
  FOREIGN KEY (admin_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- admin-created asset references (nullable already; NO ACTION blocked erasure)
ALTER TABLE public.audience_segments DROP CONSTRAINT IF EXISTS audience_segments_created_by_fkey;
ALTER TABLE public.audience_segments ADD CONSTRAINT audience_segments_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.email_automation_flows DROP CONSTRAINT IF EXISTS email_automation_flows_created_by_fkey;
ALTER TABLE public.email_automation_flows ADD CONSTRAINT email_automation_flows_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.newsletter_campaigns DROP CONSTRAINT IF EXISTS newsletter_campaigns_created_by_fkey;
ALTER TABLE public.newsletter_campaigns ADD CONSTRAINT newsletter_campaigns_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.post_reports DROP CONSTRAINT IF EXISTS post_reports_moderator_id_fkey;
ALTER TABLE public.post_reports ADD CONSTRAINT post_reports_moderator_id_fkey
  FOREIGN KEY (moderator_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_granted_by_fkey;
ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_granted_by_fkey
  FOREIGN KEY (granted_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- auth.users-referencing columns (were NOT NULL NO ACTION -> blocked erasure)
ALTER TABLE public.email_templates DROP CONSTRAINT IF EXISTS email_templates_created_by_fkey;
ALTER TABLE public.email_templates ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.email_templates DROP CONSTRAINT IF EXISTS email_templates_updated_by_fkey;
ALTER TABLE public.email_templates ALTER COLUMN updated_by DROP NOT NULL;
ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_updated_by_fkey
  FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.email_template_versions DROP CONSTRAINT IF EXISTS email_template_versions_changed_by_fkey;
ALTER TABLE public.email_template_versions ALTER COLUMN changed_by DROP NOT NULL;
ALTER TABLE public.email_template_versions ADD CONSTRAINT email_template_versions_changed_by_fkey
  FOREIGN KEY (changed_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.feature_flags DROP CONSTRAINT IF EXISTS feature_flags_created_by_fkey;
ALTER TABLE public.feature_flags ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE public.feature_flags ADD CONSTRAINT feature_flags_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.translation_change_log DROP CONSTRAINT IF EXISTS translation_change_log_changed_by_fkey;
ALTER TABLE public.translation_change_log ALTER COLUMN changed_by DROP NOT NULL;
ALTER TABLE public.translation_change_log ADD CONSTRAINT translation_change_log_changed_by_fkey
  FOREIGN KEY (changed_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- auth.users-referencing telemetry (NOT NULL, no retention purpose -> the
-- erasure pipeline DELETES these rows; FK kept as-is, deletion precedes deleteUser)
-- translation_usage_analytics.user_id / translation_sync_status.user_id: see registry.

-- ============================================================================
-- 2. Pipeline tables — RLS on, zero client policies (default-deny), service_role only
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.privacy_erasure_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'held', 'failed')),
  requested_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  error text
);
CREATE INDEX IF NOT EXISTS privacy_erasure_requests_status_idx
  ON public.privacy_erasure_requests (status, created_at);

CREATE TABLE IF NOT EXISTS public.privacy_legal_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope = 'account' OR scope LIKE 'table:%'),
  reason text NOT NULL,
  placed_by text NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  released_at timestamptz
);
CREATE INDEX IF NOT EXISTS privacy_legal_holds_profile_idx
  ON public.privacy_legal_holds (profile_id) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS public.privacy_erasure_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid,
  profile_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('completed', 'held', 'failed')),
  per_table jsonb NOT NULL DEFAULT '{}'::jsonb,
  holds jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS privacy_erasure_receipts_profile_idx
  ON public.privacy_erasure_receipts (profile_id, created_at);

CREATE TABLE IF NOT EXISTS public.privacy_erasure_registry (
  table_name text NOT NULL,
  user_column text NOT NULL DEFAULT '',
  action text NOT NULL CHECK (action IN ('delete', 'anonymize', 'note')),
  rationale text NOT NULL,
  UNIQUE (table_name, user_column)
);

ALTER TABLE public.privacy_erasure_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_legal_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_erasure_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_erasure_registry ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.privacy_erasure_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.privacy_legal_holds FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.privacy_erasure_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.privacy_erasure_registry FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_erasure_requests TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_legal_holds TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_erasure_receipts TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_erasure_registry TO service_role;

COMMENT ON TABLE public.privacy_erasure_receipts IS
  'GDPR Art. 17 erasure receipts (t_3498002b): one row per erase_user_data run — per-table delete/anonymize counts, active legal holds, out-of-scope notes. The audit record for erasure; pg_cron also records the returned jsonb in cron.job_run_details.';
COMMENT ON TABLE public.privacy_legal_holds IS
  'Legal-hold exceptions to erasure (t_3498002b): scope account (refuses the whole erasure) or table:<name> (skips one table). Active = released_at IS NULL and (expires_at IS NULL or future). Service-role/admin lane only.';
COMMENT ON TABLE public.privacy_erasure_registry IS
  'Per-table erasure contract (t_3498002b): delete | anonymize | note per user-identifier surface, rationale measured from pg_constraint at authoring time. Amend in place; erase_user_data reads it at run time.';

-- ============================================================================
-- 3. Registry seed — classified from the live catalog (pg_constraint +
--    information_schema), 2026-12-19. G7: trails retained, identifiers nulled.
-- ============================================================================

INSERT INTO public.privacy_erasure_registry (table_name, user_column, action, rationale) VALUES
  -- delete: user-specific telemetry/state, no FK (orphans) or NOT NULL NO ACTION (blocker)
  ('user_events', 'user_id', 'delete', 'client analytics events; no FK — orphans after account deletion; app GDPR export reads it pre-erasure only'),
  ('oauth_signup_context', 'user_id', 'delete', 'signup-context ephemera; no FK; prune cron would remove eventually'),
  ('chat_flood_counters', 'profile_id', 'delete', 'rate-limit state; no FK'),
  ('analytics_user_activity', 'user_id', 'delete', 'activity analytics; no FK'),
  ('translation_usage_analytics', 'user_id', 'delete', 'telemetry; NOT NULL NO ACTION FK on auth.users blocked deleteUser — delete unblocks'),
  ('translation_sync_status', 'user_id', 'delete', 'device sync state; NOT NULL NO ACTION FK on auth.users blocked deleteUser — delete unblocks'),
  -- anonymize: G7 retention surfaces — row stays, identifier nulled
  ('admin_audit_log', 'admin_id', 'anonymize', 'admin security trail retained (G7); FK converted to SET NULL'),
  ('audience_segments', 'created_by', 'anonymize', 'segment asset retained; creator nulled'),
  ('email_automation_flows', 'created_by', 'anonymize', 'flow asset retained; creator nulled'),
  ('email_template_versions', 'changed_by', 'anonymize', 'template version trail retained; changer nulled'),
  ('email_templates', 'created_by', 'anonymize', 'template asset retained; creator nulled'),
  ('email_templates', 'updated_by', 'anonymize', 'template asset retained; updater nulled'),
  ('feature_flags', 'created_by', 'anonymize', 'flag asset retained; creator nulled'),
  ('newsletter_campaigns', 'created_by', 'anonymize', 'campaign asset retained; creator nulled'),
  ('post_reports', 'moderator_id', 'anonymize', 'report trail retained; moderator nulled'),
  ('user_roles', 'granted_by', 'anonymize', 'role grant retained; granter nulled'),
  ('translation_change_log', 'changed_by', 'anonymize', 'translation workflow trail retained; changer nulled'),
  ('audit_logs', 'user_id', 'anonymize', 'security audit trail (G7, 20261214040000)'),
  ('device_attestations', 'user_id', 'anonymize', 'device-trust trail (G7)'),
  ('email_audit_log', 'user_id', 'anonymize', 'email audit trail (G7)'),
  ('email_audit_log', 'target_user_id', 'anonymize', 'email audit target reference (G7)'),
  ('image_upload_metrics', 'user_id', 'anonymize', 'upload telemetry'),
  ('moderation_queue', 'reporter_id', 'anonymize', 'moderation trail (G7)'),
  ('moderation_queue', 'reviewed_by', 'anonymize', 'moderation trail (G7)'),
  ('translation_analytics', 'user_id', 'anonymize', 'translation telemetry'),
  ('translation_errors', 'user_id', 'anonymize', 'translation telemetry'),
  ('api_analytics', 'user_id', 'anonymize', 'API analytics'),
  ('email_logs', 'recipient_id', 'anonymize', 'email delivery log'),
  ('post_activity_logs', 'related_profile_id', 'anonymize', 'activity log referencing erased user; row retained (actor-owned)'),
  ('user_notifications', 'actor_id', 'anonymize', 'notification trail; recipient-side rows cascade with the user'),
  ('forum_notifications', 'actor_id', 'anonymize', 'forum notification trail'),
  ('forum_conversations', 'created_by', 'anonymize', 'conversation retained; creator nulled'),
  ('forum_moderator_logs', 'moderator_id', 'anonymize', 'moderation log retained; moderator nulled'),
  ('forum_moderator_logs', 'target_profile_id', 'anonymize', 'moderation log retained; target nulled'),
  ('forum_reports', 'reported_profile_id', 'anonymize', 'report retained; reported party nulled'),
  ('forum_reports', 'moderator_id', 'anonymize', 'report retained; moderator nulled'),
  ('forum_user_badges', 'awarded_by', 'anonymize', 'badge retained; awarder nulled'),
  ('forum_user_warnings', 'moderator_id', 'anonymize', 'warning retained; moderator nulled'),
  ('forum_user_warnings', 'ban_lifted_by', 'anonymize', 'warning retained; lifter nulled'),
  ('trusted_flaggers', 'designated_by', 'anonymize', 'flagger status retained; designator nulled'),
  ('display_name_overrides', 'overridden_by', 'anonymize', 'override retained; author nulled'),
  ('forum_announcements', 'created_by', 'anonymize', 'announcement retained; author nulled'),
  ('forum_announcements', 'updated_by', 'anonymize', 'announcement retained'),
  ('forum_announcement_analytics', 'profile_id', 'anonymize', 'announcement analytics retained'),
  ('moderation_actions', 'actor_id', 'anonymize', 'moderation action retained (G7 comment on 20261215110000)'),
  ('partner_network_admins', 'profile_id', 'anonymize', 'partner admin mapping retained; profile nulled'),
  ('households', 'created_by', 'anonymize', 'shared asset; creator reference nulled'),
  -- note: out-of-scope surfaces (no DB-side erasure path; rationale recorded)
  ('telegram_user_activity', 'user_id', 'note', 'Telegram numeric keyspace (bigint); no profile-uuid mapping in the DB — bot unlink lane governs'),
  ('whatsapp_user_states', 'phone_number', 'note', 'phone keyspace; 30m DDL TTL self-expires'),
  ('email_suppression_list', 'email', 'note', 'compliance record; unsubscribe policy governs (consent lane t_1d8ea7b9)'),
  ('email_suppressions', 'email', 'note', 'compliance record; unsubscribe policy governs (consent lane t_1d8ea7b9)'),
  ('newsletter_subscribers', 'email', 'note', 'consent record; consent lane governs deletion vs suppression (t_1d8ea7b9)'),
  ('email_bounce_events', 'email', 'note', 'email keyspace; suppression history retained'),
  ('__cascade__', '', 'note', 'owned rows (posts, comments, forum, forum_messages, rooms, address, views, bookmarks, likes, reviews, device_tokens, mfa_*, notifications recipient-side, ...) are removed by FK ON DELETE CASCADE per 20261214040000_account_erasure_cascade')
ON CONFLICT (table_name, user_column) DO NOTHING;

-- ============================================================================
-- 4. erase_user_data — the per-table driver
-- ============================================================================

CREATE OR REPLACE FUNCTION public.erase_user_data(p_profile_id uuid, p_request_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_rec record;
  v_holds jsonb;
  v_table_hold boolean;
  v_result jsonb := '{}'::jsonb;
  v_notes jsonb := '[]'::jsonb;
  v_count integer;
BEGIN
  IF p_profile_id IS NULL THEN
    RAISE EXCEPTION 'erase_user_data: profile_id is required';
  END IF;

  SELECT coalesce(
           jsonb_agg(
             jsonb_build_object('scope', h.scope, 'reason', h.reason,
                                'placed_at', h.placed_at, 'expires_at', h.expires_at)
             ORDER BY h.placed_at),
           '[]'::jsonb)
    INTO v_holds
    FROM public.privacy_legal_holds h
   WHERE h.profile_id = p_profile_id
     AND h.released_at IS NULL
     AND (h.expires_at IS NULL OR h.expires_at > now());

  -- Account-level legal hold: refuse the erasure, still issue the receipt.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_holds) e WHERE e->>'scope' = 'account') THEN
    INSERT INTO public.privacy_erasure_receipts (request_id, profile_id, status, per_table, holds, notes)
    VALUES (p_request_id, p_profile_id, 'held', '{}'::jsonb, v_holds, '[]'::jsonb);
    RETURN jsonb_build_object('status', 'held', 'holds', v_holds);
  END IF;

  FOR v_rec IN
    SELECT r.table_name, r.user_column, r.action, r.rationale
      FROM public.privacy_erasure_registry r
     ORDER BY r.table_name, r.user_column
  LOOP
    IF v_rec.action = 'note' THEN
      v_notes := v_notes || jsonb_build_object('table', v_rec.table_name, 'note', v_rec.rationale);
      CONTINUE;
    END IF;

    IF to_regclass('public.' || quote_ident(v_rec.table_name)) IS NULL THEN
      v_result := v_result || jsonb_build_object(
        v_rec.table_name, jsonb_build_object('action', v_rec.action, 'absent', true));
      CONTINUE;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.privacy_legal_holds h
       WHERE h.profile_id = p_profile_id
         AND h.released_at IS NULL
         AND (h.expires_at IS NULL OR h.expires_at > now())
         AND h.scope = 'table:' || v_rec.table_name
    ) INTO v_table_hold;

    IF v_table_hold THEN
      v_result := v_result || jsonb_build_object(
        v_rec.table_name, jsonb_build_object('action', v_rec.action, 'retained_hold', true));
      CONTINUE;
    END IF;

    IF v_rec.action = 'delete' THEN
      EXECUTE format('DELETE FROM public.%I WHERE %I = $1',
                     v_rec.table_name, v_rec.user_column) USING p_profile_id;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      v_result := v_result || jsonb_build_object(
        v_rec.table_name, jsonb_build_object('action', 'delete', 'deleted', v_count));
    ELSIF v_rec.action = 'anonymize' THEN
      EXECUTE format('UPDATE public.%I SET %I = NULL WHERE %I = $1',
                     v_rec.table_name, v_rec.user_column, v_rec.user_column) USING p_profile_id;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      v_result := v_result || jsonb_build_object(
        v_rec.table_name, jsonb_build_object('action', 'anonymize', 'anonymized', v_count));
    ELSE
      v_result := v_result || jsonb_build_object(
        v_rec.table_name, jsonb_build_object('action', v_rec.action, 'skipped', 'unknown action'));
    END IF;
  END LOOP;

  -- Profile tombstone: when the row still exists (account kept), anonymise the
  -- PII columns and stamp deleted_at. NOT NULL operational columns
  -- (location, preferred_contact_method, is_active handled separately) are a
  -- recorded remainder; is_active=false hides the shell from live paths.
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = p_profile_id) THEN
    UPDATE public.profiles SET
      deleted_at = now(),
      is_active = false,
      nickname = 'Deleted',
      first_name = 'Deleted',
      second_name = 'Deleted',
      email = p_profile_id::text || '@erased.invalid',
      phone = NULL,
      phone_number = NULL,
      bio = NULL,
      about_me = NULL,
      birth_date = NULL,
      dietary_preferences = NULL,
      food_allergies = NULL,
      telegram_id = NULL,
      telegram_username = NULL,
      whatsapp_phone = NULL,
      avatar_url = NULL,
      facebook = NULL,
      instagram = NULL,
      twitter = NULL,
      transportation = NULL,
      verification_code = NULL,
      verification_code_expires_at = NULL
    WHERE id = p_profile_id;
    v_result := v_result || jsonb_build_object('profiles', jsonb_build_object('action', 'tombstone', 'tombstoned', 1));
  END IF;

  INSERT INTO public.privacy_erasure_receipts (request_id, profile_id, status, per_table, holds, notes)
  VALUES (p_request_id, p_profile_id, 'completed', v_result, v_holds, v_notes);

  RETURN jsonb_build_object('status', 'completed', 'per_table', v_result,
                            'holds', v_holds, 'notes', v_notes);
END;
$$;

-- ============================================================================
-- 5. request_account_erasure — queue intake (idempotent on pending)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.request_account_erasure(
  p_profile_id uuid,
  p_reason text DEFAULT 'admin',
  p_requested_by text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_profile_id IS NULL THEN
    RAISE EXCEPTION 'request_account_erasure: profile_id is required';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'request_account_erasure: reason is required';
  END IF;

  SELECT id INTO v_id
    FROM public.privacy_erasure_requests
   WHERE profile_id = p_profile_id AND status = 'pending'
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  INSERT INTO public.privacy_erasure_requests (profile_id, reason, requested_by)
  VALUES (p_profile_id, trim(p_reason), p_requested_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- ============================================================================
-- 6. process_privacy_erasure_queue — the job (pg_cron drain)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.process_privacy_erasure_queue(p_limit integer DEFAULT 10)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_req record;
  v_res jsonb;
  v_st text;
  v_done integer := 0;
  v_held integer := 0;
  v_failed integer := 0;
  v_err text;
BEGIN
  FOR v_req IN
    UPDATE public.privacy_erasure_requests
       SET status = 'processing', started_at = now()
     WHERE id IN (
       SELECT id FROM public.privacy_erasure_requests
        WHERE status = 'pending'
        ORDER BY created_at
        LIMIT p_limit)
    RETURNING id, profile_id
  LOOP
    BEGIN
      v_res := public.erase_user_data(v_req.profile_id, v_req.id);
      v_st := v_res->>'status';
      IF v_st = 'held' THEN
        UPDATE public.privacy_erasure_requests
           SET status = 'held', completed_at = now()
         WHERE id = v_req.id;
        v_held := v_held + 1;
      ELSE
        UPDATE public.privacy_erasure_requests
           SET status = 'completed', completed_at = now()
         WHERE id = v_req.id;
        v_done := v_done + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
      UPDATE public.privacy_erasure_requests
         SET status = 'failed', completed_at = now(), error = v_err
       WHERE id = v_req.id;
      v_failed := v_failed + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object('processed', v_done + v_held + v_failed,
                            'completed', v_done, 'held', v_held, 'failed', v_failed);
END;
$$;

-- ============================================================================
-- 7. Execute grants — service_role only (house pattern)
-- ============================================================================

REVOKE EXECUTE ON FUNCTION public.erase_user_data(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.request_account_erasure(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.process_privacy_erasure_queue(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_user_data(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.request_account_erasure(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.process_privacy_erasure_queue(integer) TO service_role;

-- ============================================================================
-- 8. Schedule — daily 04:20 (free slot; 04:15/04:30/04:45 neighbours taken)
-- ============================================================================

DO $$
DECLARE job_id bigint;
BEGIN
  IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
    -- Unschedule-then-schedule, guarded by job existence: unschedule(text)
    -- raises "could not find valid entry" when the job is absent (prod
    -- first-apply) and only matches jobs owned by current_user, so the job
    -- is cleared by jobid (house idiom: 20261126091000, 20261219060000).
    FOR job_id IN
      SELECT jobid FROM cron.job WHERE jobname = 'process-privacy-erasure-queue'
    LOOP
      PERFORM cron.unschedule(job_id);
    END LOOP;
    PERFORM cron.schedule(
      'process-privacy-erasure-queue',
      '20 4 * * *',
      'SELECT public.process_privacy_erasure_queue()');
  END IF;
END $$;

COMMENT ON FUNCTION public.erase_user_data(uuid, uuid) IS
  'GDPR Art. 17 erasure driver (t_3498002b): per-table delete/anonymise from privacy_erasure_registry, legal-hold exceptions (account => refuse, table:<name> => skip), profile tombstone, receipt issued. Atomic — a failure aborts the whole erasure. Returns the receipt jsonb. Called by deleteAccount before auth.admin.deleteUser, and by process_privacy_erasure_queue.';
COMMENT ON FUNCTION public.request_account_erasure(uuid, text, text) IS
  'Queue an erasure request (t_3498002b): idempotent while a pending request exists for the profile; returns the request id. Service-role/admin lane only.';
COMMENT ON FUNCTION public.process_privacy_erasure_queue(integer) IS
  'Drain pending erasure requests (t_3498002b), max p_limit per run; per-request exception guard records failures for retry, held requests park with their receipt. Run daily via pg_cron: cron.schedule(''process-privacy-erasure-queue'', ''20 4 * * *'', ''SELECT public.process_privacy_erasure_queue()'').';