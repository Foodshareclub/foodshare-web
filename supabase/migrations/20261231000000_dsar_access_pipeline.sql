-- t_d7ca8c7b: GDPR Art. 15 DSAR intake + automated export pipeline.
--
-- Design (card comment 5307, D1–D5):
--   * privacy_dsar_requests — intake registry: channel (web_form | email |
--     admin), status machine pending → identity_verified → processing →
--     completed | rejected | failed, identity-proof fields, and the 30-day
--     SLA (due_at = received_at + 30 days, Art. 12(3) one month).
--   * Identity proofing is the export GATE: generate_dsar_export refuses any
--     request that is not identity_verified. web_form intake self-proves via
--     the authenticated session (identity_method='authenticated_session',
--     set at intake — the caller is logged into the very account they are
--     asking about); email/admin intake stays pending until an operator
--     records verification through verify_dsar_identity() (service lane)
--     after confirming email ownership out of band. No document images or
--     numbers are stored anywhere — result-only, the identity_verifications
--     rule (t_d934fd07 D5).
--   * privacy_dsar_exports — one Art. 15 payload per request: explicit
--     column whitelists per surface (profile, own posts, own chat messages,
--     own reviews, own notifications WITHOUT actor_id, own activity events,
--     own forum messages). Third-party PII is structurally absent: no other
--     profile is ever selected, counterparty identifiers are not projected,
--     and security columns (verification codes, lockout state, ban reasons)
--     are excluded from the profile projection. payload_md5 fingerprints the
--     delivered bytes.
--   * privacy_dsar_audit — append-only trail (SELECT+INSERT grants only):
--     every intake / verification / export transition with actor + detail.
--   * process_dsar_queue — pg_cron daily drain (erasure-queue shape):
--     identity_verified → generate_dsar_export, per-request exception guard,
--     failures recorded for retry.
--   * dsar_sla_report — the SLA tracking surface: open/overdue counts,
--     completion stats, median days to complete.
--
-- Grant shape mirrors 20261219120000 (privacy erasure pipeline): RLS
-- enabled, REVOKE from PUBLIC/anon/authenticated, service_role-only table
-- and EXECUTE grants; all functions SECURITY DEFINER with pinned
-- search_path. The web intake (api-v1-privacy) calls the RPCs through the
-- service client after authenticating the caller — same lane as
-- deleteAccount → erase_user_data.
--
-- Idempotent: IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS /
-- ON CONFLICT DO NOTHING / jobid-guarded unschedule.

-- ============================================================================
-- 1. Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.privacy_dsar_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL,
  channel text NOT NULL DEFAULT 'web_form'
    CHECK (channel IN ('web_form', 'email', 'admin')),
  request_type text NOT NULL DEFAULT 'access'
    CHECK (request_type IN ('access')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'identity_verified', 'processing',
                      'completed', 'rejected', 'failed')),
  identity_method text,
  identity_verified_at timestamptz,
  identity_verified_by uuid,
  notes text,
  received_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now() + INTERVAL '30 days',
  started_at timestamptz,
  completed_at timestamptz,
  error text,
  CONSTRAINT privacy_dsar_requests_profile_id_fkey
    FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
  CONSTRAINT privacy_dsar_requests_identity_verified_by_fkey
    FOREIGN KEY (identity_verified_by) REFERENCES public.profiles(id)
    ON DELETE SET NULL
);
-- migration-safety: allow create-index-not-concurrent (table created above in this migration)
CREATE INDEX IF NOT EXISTS privacy_dsar_requests_status_idx
  ON public.privacy_dsar_requests (status, received_at);
-- migration-safety: allow create-index-not-concurrent (table created above in this migration)
CREATE INDEX IF NOT EXISTS privacy_dsar_requests_profile_idx
  ON public.privacy_dsar_requests (profile_id, received_at);

CREATE TABLE IF NOT EXISTS public.privacy_dsar_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  payload jsonb NOT NULL,
  payload_md5 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  CONSTRAINT privacy_dsar_exports_request_id_fkey
    FOREIGN KEY (request_id) REFERENCES public.privacy_dsar_requests(id)
    ON DELETE CASCADE,
  CONSTRAINT privacy_dsar_exports_profile_id_fkey
    FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE
);
-- migration-safety: allow create-index-not-concurrent (table created above in this migration)
CREATE UNIQUE INDEX IF NOT EXISTS privacy_dsar_exports_request_uidx
  ON public.privacy_dsar_exports (request_id);

CREATE TABLE IF NOT EXISTS public.privacy_dsar_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid,
  profile_id uuid,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'operator', 'system')),
  actor_id uuid,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT privacy_dsar_audit_request_id_fkey
    FOREIGN KEY (request_id) REFERENCES public.privacy_dsar_requests(id)
    ON DELETE SET NULL,
  CONSTRAINT privacy_dsar_audit_profile_id_fkey
    FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE SET NULL
);
-- migration-safety: allow create-index-not-concurrent (table created above in this migration)
CREATE INDEX IF NOT EXISTS privacy_dsar_audit_request_idx
  ON public.privacy_dsar_audit (request_id, created_at);

ALTER TABLE public.privacy_dsar_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_dsar_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.privacy_dsar_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.privacy_dsar_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.privacy_dsar_exports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.privacy_dsar_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_dsar_requests TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_dsar_exports TO service_role;
-- Append-only: no UPDATE/DELETE grant on the audit trail (G7 trail rule —
-- rows survive identity erasure via SET NULL FKs, never get rewritten).
-- Explicit REVOKE: the platform's default privileges hand service_role ALL
-- on public tables, so INSERT-only must be asserted by taking the rest back.
GRANT SELECT, INSERT ON public.privacy_dsar_audit TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER ON public.privacy_dsar_audit FROM service_role;

COMMENT ON TABLE public.privacy_dsar_requests IS
  'GDPR Art. 15 DSAR registry (t_d7ca8c7b): intake channel, status machine pending → identity_verified → processing → completed | rejected | failed, identity-proof fields, 30-day SLA due_at. Service-role/admin lane only; web intake rides api-v1-privacy through the service client.';
COMMENT ON TABLE public.privacy_dsar_exports IS
  'GDPR Art. 15 export payloads (t_d7ca8c7b): one row per request (unique request_id), explicit column-whitelist projections with third-party PII structurally absent; payload_md5 fingerprints the delivered bytes. Owner-only download through api-v1-privacy.';
COMMENT ON TABLE public.privacy_dsar_audit IS
  'DSAR audit trail (t_d7ca8c7b): append-only — SELECT+INSERT grants only, no UPDATE/DELETE for any role; identity erasure nulls the FK ids (G7), the trail survives.';

-- ============================================================================
-- 2. request_dsar_access — intake (idempotent while open)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.request_dsar_access(
  p_profile_id uuid,
  p_channel text DEFAULT 'web_form',
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_profile_id IS NULL THEN
    RAISE EXCEPTION 'request_dsar_access: profile_id is required';
  END IF;
  IF p_channel NOT IN ('web_form', 'email', 'admin') THEN
    RAISE EXCEPTION 'request_dsar_access: invalid channel %', p_channel;
  END IF;

  -- Idempotent while an open (unfulfilled, unrejected) request exists.
  SELECT id INTO v_id
    FROM public.privacy_dsar_requests
   WHERE profile_id = p_profile_id
     AND status IN ('pending', 'identity_verified', 'processing')
   ORDER BY received_at DESC
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  INSERT INTO public.privacy_dsar_requests (profile_id, channel, notes)
  VALUES (p_profile_id, p_channel, NULLIF(trim(p_notes), ''))
  RETURNING id INTO v_id;

  -- web_form self-proves via the authenticated session (D2): the caller is
  -- logged into the account they are asking about. email/admin intake stays
  -- pending until an operator records verification.
  IF p_channel = 'web_form' THEN
    UPDATE public.privacy_dsar_requests
       SET status = 'identity_verified',
           identity_method = 'authenticated_session',
           identity_verified_at = now()
     WHERE id = v_id;
    INSERT INTO public.privacy_dsar_audit
      (request_id, profile_id, actor_type, actor_id, action, detail)
    VALUES (v_id, p_profile_id, 'user', p_profile_id,
            'identity_verified',
            jsonb_build_object('method', 'authenticated_session',
                               'channel', p_channel));
  END IF;

  INSERT INTO public.privacy_dsar_audit
    (request_id, profile_id, actor_type, actor_id, action, detail)
  VALUES (v_id, p_profile_id,
          CASE WHEN p_channel = 'web_form' THEN 'user' ELSE 'operator' END,
          p_profile_id, 'intake',
          jsonb_build_object('channel', p_channel,
                             'has_notes', (NULLIF(trim(p_notes), '') IS NOT NULL)));

  RETURN v_id;
END;
$$;

-- ============================================================================
-- 3. verify_dsar_identity — operator proofing for email/admin intake
-- ============================================================================

CREATE OR REPLACE FUNCTION public.verify_dsar_identity(
  p_request_id uuid,
  p_method text,
  p_verified_by uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_method NOT IN ('email_ownership', 'account_recovery', 'operator_review')
     OR p_method IS NULL THEN
    RAISE EXCEPTION 'verify_dsar_identity: invalid method %', p_method;
  END IF;

  UPDATE public.privacy_dsar_requests
     SET status = 'identity_verified',
         identity_method = p_method,
         identity_verified_at = now(),
         identity_verified_by = p_verified_by
   WHERE id = p_request_id
     AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'verify_dsar_identity: request % is not pending',
      p_request_id;
  END IF;

  INSERT INTO public.privacy_dsar_audit
    (request_id, profile_id, actor_type, actor_id, action, detail)
  SELECT id, profile_id, 'operator', p_verified_by, 'identity_verified',
         jsonb_build_object('method', p_method)
    FROM public.privacy_dsar_requests
   WHERE id = p_request_id;
END;
$$;

-- ============================================================================
-- 4. generate_dsar_export — the Art. 15 payload builder
-- ============================================================================
-- Explicit column whitelists: a surface appears only with its listed columns,
-- so a future column added to posts/profiles never leaks into an export by
-- default. Third-party PII rules: (a) no other profile is ever selected;
-- (b) counterparty identifiers (user_notifications.actor_id) are not
-- projected; (c) security columns (verification codes, lockout state,
-- ban_reason) are excluded from the profile projection.

CREATE OR REPLACE FUNCTION public.generate_dsar_export(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req public.privacy_dsar_requests%ROWTYPE;
  v_profile jsonb;
  v_posts jsonb;
  v_messages jsonb;
  v_reviews jsonb;
  v_notifications jsonb;
  v_events jsonb;
  v_forum jsonb;
  v_payload jsonb;
  v_export_id uuid;
BEGIN
  SELECT * INTO v_req FROM public.privacy_dsar_requests WHERE id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'generate_dsar_export: request % not found', p_request_id;
  END IF;

  -- Identity proofing is the export gate (D2).
  IF v_req.status <> 'identity_verified' THEN
    RAISE EXCEPTION 'generate_dsar_export: request % not identity_verified (status=%)',
      p_request_id, v_req.status;
  END IF;

  UPDATE public.privacy_dsar_requests
     SET status = 'processing', started_at = now()
   WHERE id = p_request_id;

  -- profile: own row, whitelist, security columns excluded.
  SELECT jsonb_build_object(
    'id', p.id, 'nickname', p.nickname, 'first_name', p.first_name,
    'second_name', p.second_name, 'email', p.email,
    'email_verified', p.email_verified, 'phone', p.phone,
    'phone_number', p.phone_number, 'whatsapp_phone', p.whatsapp_phone,
    'bio', p.bio, 'about_me', p.about_me, 'location', p.location,
    'language', p.language, 'preferred_locale', p.preferred_locale,
    'preferred_contact_method', p.preferred_contact_method,
    'profile_visibility', p.profile_visibility, 'is_volunteer', p.is_volunteer,
    'is_verified', p.is_verified, 'dietary_preferences', p.dietary_preferences,
    'food_allergies', p.food_allergies, 'transportation', p.transportation,
    'avatar_url', p.avatar_url, 'instagram', p.instagram,
    'facebook', p.facebook, 'twitter', p.twitter,
    'telegram_username', p.telegram_username,
    'created_time', p.created_time, 'updated_at', p.updated_at,
    'last_seen_at', p.last_seen_at, 'birth_date', p.birth_date
  ) INTO v_profile
  FROM public.profiles p
  WHERE p.id = v_req.profile_id;

  -- own posts (listings): whitelist; admin_notes/metadata/embedding excluded.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', po.id, 'post_name', po.post_name,
    'post_description', po.post_description, 'post_type', po.post_type,
    'quantity', po.quantity, 'condition', po.condition,
    'images', po.images, 'post_address', po.post_address,
    'location', po.location, 'location_type', po.location_type,
    'available_hours', po.available_hours, 'opening_hours', po.opening_hours,
    'allergens', po.allergens, 'may_contain', po.may_contain,
    'is_active', po.is_active, 'is_arranged', po.is_arranged,
    'created_at', po.created_at, 'updated_at', po.updated_at,
    'expires_at', po.expires_at
  ) ORDER BY po.created_at), '[]'::jsonb) INTO v_posts
  FROM public.posts po
  WHERE po.profile_id = v_req.profile_id;

  -- own chat messages (room_participants): own rows only; the counterparty
  -- identity is never projected — room_id is the user's own conversation
  -- context, not another user's data.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', m.id, 'room_id', m.room_id, 'text', m.text, 'image', m.image,
    'timestamp', m.timestamp, 'client_message_id', m.client_message_id
  ) ORDER BY m.timestamp), '[]'::jsonb) INTO v_messages
  FROM public.room_participants m
  WHERE m.profile_id = v_req.profile_id;

  -- own reviews.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', r.id, 'post_id', r.post_id, 'feedback', r.feedback,
    'notes', r.notes, 'reviewed_rating', r.reviewed_rating,
    'created_at', r.created_at
  ) ORDER BY r.created_at), '[]'::jsonb) INTO v_reviews
  FROM public.reviews r
  WHERE r.profile_id = v_req.profile_id;

  -- own notifications, actor_id NOT projected (third-party identifier).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', n.id, 'title', n.title, 'body', n.body, 'type', n.type,
    'is_read', n.is_read, 'post_id', n.post_id, 'review_id', n.review_id,
    'room_id', n.room_id, 'created_at', n.created_at
  ) ORDER BY n.created_at), '[]'::jsonb) INTO v_notifications
  FROM public.user_notifications n
  WHERE n.recipient_id = v_req.profile_id;

  -- own activity events.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', e.id, 'event_type', e.event_type, 'event_data', e.event_data,
    'created_at', e.created_at
  ) ORDER BY e.created_at), '[]'::jsonb) INTO v_events
  FROM public.user_events e
  WHERE e.user_id = v_req.profile_id;

  -- own forum messages (sender-scoped).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', f.id, 'conversation_id', f.conversation_id, 'content', f.content,
    'is_edited', f.is_edited, 'created_at', f.created_at
  ) ORDER BY f.created_at), '[]'::jsonb) INTO v_forum
  FROM public.forum_messages f
  WHERE f.sender_id = v_req.profile_id;

  v_payload := jsonb_build_object(
    'exportVersion', '1.0',
    'generatedAt', now(),
    'requestId', p_request_id,
    'profile', v_profile,
    'posts', v_posts,
    'messages', v_messages,
    'reviews', v_reviews,
    'notifications', v_notifications,
    'activityEvents', v_events,
    'forumMessages', v_forum,
    'thirdPartyPiiExclusions', jsonb_build_object(
      'otherProfilesIncluded', false,
      'notificationActorIdsProjected', false,
      'securityColumnsExcluded', true
    )
  );

  INSERT INTO public.privacy_dsar_exports
    (request_id, profile_id, payload, payload_md5)
  VALUES (p_request_id, v_req.profile_id, v_payload, md5(v_payload::text))
  RETURNING id INTO v_export_id;

  UPDATE public.privacy_dsar_requests
     SET status = 'completed', completed_at = now(), error = NULL
   WHERE id = p_request_id;

  INSERT INTO public.privacy_dsar_audit
    (request_id, profile_id, actor_type, actor_id, action, detail)
  VALUES (p_request_id, v_req.profile_id, 'system', NULL,
          'export_generated',
          jsonb_build_object(
            'export_id', v_export_id,
            'payload_md5', md5(v_payload::text),
            'counts', jsonb_build_object(
              'posts', jsonb_array_length(v_posts),
              'messages', jsonb_array_length(v_messages),
              'reviews', jsonb_array_length(v_reviews),
              'notifications', jsonb_array_length(v_notifications),
              'activityEvents', jsonb_array_length(v_events),
              'forumMessages', jsonb_array_length(v_forum)
            )
          ));

  RETURN jsonb_build_object(
    'status', 'completed',
    'request_id', p_request_id,
    'export_id', v_export_id,
    'payload_md5', md5(v_payload::text)
  );
END;
$$;

-- ============================================================================
-- 5. process_dsar_queue — the job (pg_cron drain)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.process_dsar_queue(p_limit integer DEFAULT 10)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req RECORD;
  v_res jsonb;
  v_done integer := 0;
  v_failed integer := 0;
  v_err text;
BEGIN
  FOR v_req IN
    SELECT id FROM public.privacy_dsar_requests
     WHERE status = 'identity_verified'
     ORDER BY received_at
     LIMIT p_limit
  LOOP
    BEGIN
      v_res := public.generate_dsar_export(v_req.id);
      v_done := v_done + 1;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
      UPDATE public.privacy_dsar_requests
         SET status = 'failed', completed_at = now(), error = v_err
       WHERE id = v_req.id;
      INSERT INTO public.privacy_dsar_audit
        (request_id, profile_id, actor_type, actor_id, action, detail)
      SELECT id, profile_id, 'system', NULL, 'export_failed',
             jsonb_build_object('error', v_err)
        FROM public.privacy_dsar_requests WHERE id = v_req.id;
      v_failed := v_failed + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object('processed', v_done + v_failed,
                            'completed', v_done, 'failed', v_failed);
END;
$$;

-- ============================================================================
-- 6. dsar_sla_report — the 30-day SLA tracking surface
-- ============================================================================

CREATE OR REPLACE FUNCTION public.dsar_sla_report()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_report jsonb;
BEGIN
  SELECT jsonb_build_object(
    'open', (SELECT count(*) FROM public.privacy_dsar_requests
              WHERE status IN ('pending', 'identity_verified', 'processing')),
    'overdue', (SELECT count(*) FROM public.privacy_dsar_requests
                 WHERE status IN ('pending', 'identity_verified', 'processing')
                   AND due_at < now()),
    'pending_identity', (SELECT count(*) FROM public.privacy_dsar_requests
                          WHERE status = 'pending'),
    'completed_total', (SELECT count(*) FROM public.privacy_dsar_requests
                         WHERE status = 'completed'),
    'completed_last_30d', (SELECT count(*) FROM public.privacy_dsar_requests
                            WHERE status = 'completed'
                              AND completed_at > now() - INTERVAL '30 days'),
    'completed_within_sla_last_30d',
      (SELECT count(*) FROM public.privacy_dsar_requests
        WHERE status = 'completed'
          AND completed_at > now() - INTERVAL '30 days'
          AND completed_at <= due_at),
    'median_days_to_complete',
      (SELECT round((percentile_cont(0.5)
                      WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM completed_at - received_at))
                     / 86400.0)::numeric, 1)
         FROM public.privacy_dsar_requests
        WHERE status = 'completed' AND completed_at IS NOT NULL),
    'oldest_open_due_at',
      (SELECT min(due_at) FROM public.privacy_dsar_requests
        WHERE status IN ('pending', 'identity_verified', 'processing'))
  ) INTO v_report;
  RETURN v_report;
END;
$$;

-- ============================================================================
-- 7. Execute grants — service_role only (house pattern)
-- ============================================================================

REVOKE EXECUTE ON FUNCTION public.request_dsar_access(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.verify_dsar_identity(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.generate_dsar_export(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.process_dsar_queue(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.dsar_sla_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_dsar_access(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_dsar_identity(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.generate_dsar_export(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.process_dsar_queue(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.dsar_sla_report() TO service_role;

-- ============================================================================
-- 8. Schedule — daily 04:25 (free slot; 04:20 erasure queue, 04:30 Sunday
-- purge, 04:45 Monday community-health)
-- ============================================================================

DO $$
DECLARE job_id bigint;
BEGIN
  IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
    FOR job_id IN
      SELECT jobid FROM cron.job WHERE jobname = 'process-dsar-export-queue'
    LOOP
      PERFORM cron.unschedule(job_id);
    END LOOP;
    PERFORM cron.schedule(
      'process-dsar-export-queue',
      '25 4 * * *',
      'SELECT public.process_dsar_queue()');
  END IF;
END $$;

COMMENT ON FUNCTION public.request_dsar_access(uuid, text, text) IS
  'Queue a DSAR (t_d7ca8c7b): idempotent while an open request exists for the profile; web_form intake self-proves via the authenticated session (identity_method=authenticated_session), email/admin intake stays pending for operator verification. Returns the request id. Service-role lane (api-v1-privacy).';
COMMENT ON FUNCTION public.verify_dsar_identity(uuid, text, uuid) IS
  'Record identity verification for an email/admin DSAR (t_d7ca8c7b): pending → identity_verified; methods email_ownership | account_recovery | operator_review. Operator lane, service-role only. Result-only — no documents stored.';
COMMENT ON FUNCTION public.generate_dsar_export(uuid) IS
  'Build the Art. 15 export payload (t_d7ca8c7b): identity_verified gate; explicit column whitelists, third-party PII structurally absent (no other profiles, actor_id not projected, security columns excluded); stores the payload + md5 fingerprint, completes the request, audits. Returns the receipt jsonb.';
COMMENT ON FUNCTION public.process_dsar_queue(integer) IS
  'Drain identity_verified DSAR requests (t_d7ca8c7b), max p_limit per run; per-request exception guard records failures for retry. Run daily via pg_cron: cron.schedule(''process-dsar-export-queue'', ''25 4 * * *'', ''SELECT public.process_dsar_queue()'').';
COMMENT ON FUNCTION public.dsar_sla_report() IS
  'DSAR 30-day SLA report (t_d7ca8c7b): open/overdue counts, pending-identity count, completion totals, within-SLA rate and median days to complete for the last 30 days, oldest open due_at.';