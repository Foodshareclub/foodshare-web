-- Containment-compatible realtime feed delivery for listings (posts).
--
-- Why: the claims-leg freshness pattern (t_374b6cc9, binding) needs listing
-- state changes to reach app/web subscribers, but posts sits behind explicit
-- privacy containment (20261106000000, 20261127230000, 20261128030000: no
-- client-role table-level SELECT; exact-location trio location/location_json/
-- post_address granted to no client role). Realtime's postgres_changes lane
-- is structurally unavailable for this table: subscribers without table-level
-- SELECT get Error 401, and the binding step-1 probe (t_75e98052 evidence)
-- proved pgoutput 17.12 publishes full rows regardless of column lists, so
-- publication membership would either deliver nothing or leak the trio.
--
-- Mechanism (t_fa4d1b3a memo, reviewer-approved + cybersecurity sign-off):
-- a watch-list-filtered AFTER trigger calls realtime.send() with an explicit
-- 13-column safe projection onto private topic 'posts-feed'; subscriber
-- access is governed by a topic-scoped authenticated-only RLS policy on
-- realtime.messages. realtime.send is used, not realtime.broadcast_changes,
-- because at the estate's pinned supabase/realtime v2.76.0 the latter
-- serializes whole NEW/OLD records (20240919163303:41) -- the trio would
-- ride every payload. realtime.send (20250128220012:8-33) is the jsonb
-- primitive underneath it and gives byte-level payload control.
--
-- Containment invariant (the proof): the 13 payload columns
-- {id, post_type, post_name, post_description, images, created_at,
-- updated_at, is_active, is_arranged, post_arranged_at, post_arranged_to,
-- expires_at, deleted_at} are a fixed literal list, each in the
-- 20261128030000:22-73 grant list; location, location_json, post_address
-- appear NOWHERE in the function body -- not in the projection, not in the
-- envelope, not in the DELETE record. Any future column addition is an
-- explicit edit requiring cybersecurity re-review (drift guard: re-run the
-- P2 byte-level 13-key/no-trio assertion on every edit -- F-4).
--
-- Hot path: increment_post_views touches only post_views (not in the watch
-- list), so counter-only UPDATEs short-circuit at the watch-list check --
-- zero broadcasts, zero realtime.messages writes. State-change events insert
-- exactly one realtime.messages row each; that single-row insert IS the
-- delivery mechanism (accepted, memo §4.1).
--
-- Privilege note: the SECURITY DEFINER function executes as its owner (the
-- migration role, supabase_admin on this estate -- P1 probe t_75e98052:
-- superuser + owner of realtime.send and realtime.messages), so no GRANT
-- fallback on realtime.messages is needed. EXECUTE is revoked from PUBLIC/
-- anon/authenticated so the trigger function is not callable via PostgREST
-- RPC (trigger execution runs as the owner, unaffected; service_role keeps
-- EXECUTE via the estate default-privilege convention, 20260812200000:22 --
-- server-only role, house-consistent).
--
-- Reversal (memo §6): DROP TRIGGER + DROP FUNCTION + DROP POLICY on
-- realtime.messages. No data rewrite, no posts privilege change survives.
--
-- Idempotent: existence-guarded function/trigger/policy (drop-then-create
-- corpus convention per 20261217080000), applies cleanly twice.

BEGIN;

-- 1. Trigger function: watch-list filter + explicit safe projection.
CREATE OR REPLACE FUNCTION public.posts_feed_broadcast()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_new jsonb;
  v_old jsonb;
BEGIN
  -- Counter-only churn (increment_post_views, baseline.sql:8898/9018) and
  -- non-feed edits touch no watch column: zero broadcasts, zero writes.
  IF TG_OP = 'UPDATE'
     AND NEW.is_active        IS NOT DISTINCT FROM OLD.is_active
     AND NEW.is_arranged      IS NOT DISTINCT FROM OLD.is_arranged
     AND NEW.post_arranged_at IS NOT DISTINCT FROM OLD.post_arranged_at
     AND NEW.post_arranged_to IS NOT DISTINCT FROM OLD.post_arranged_to
     AND NEW.expires_at       IS NOT DISTINCT FROM OLD.expires_at
     AND NEW.deleted_at       IS NOT DISTINCT FROM OLD.deleted_at THEN
    RETURN NULL;
  END IF;

  IF TG_OP <> 'DELETE' THEN
    v_new := pg_catalog.jsonb_build_object(
      'id', NEW.id, 'post_type', NEW.post_type,
      'post_name', NEW.post_name, 'post_description', NEW.post_description,
      'images', NEW.images, 'created_at', NEW.created_at,
      'updated_at', NEW.updated_at, 'is_active', NEW.is_active,
      'is_arranged', NEW.is_arranged,
      'post_arranged_at', NEW.post_arranged_at,
      'post_arranged_to', NEW.post_arranged_to,
      'expires_at', NEW.expires_at, 'deleted_at', NEW.deleted_at);
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_old := pg_catalog.jsonb_build_object(
      'id', OLD.id, 'post_type', OLD.post_type,
      'post_name', OLD.post_name, 'post_description', OLD.post_description,
      'images', OLD.images, 'created_at', OLD.created_at,
      'updated_at', OLD.updated_at, 'is_active', OLD.is_active,
      'is_arranged', OLD.is_arranged,
      'post_arranged_at', OLD.post_arranged_at,
      'post_arranged_to', OLD.post_arranged_to,
      'expires_at', OLD.expires_at, 'deleted_at', OLD.deleted_at);
  END IF;

  -- Envelope mirrors realtime.broadcast_changes (v2.76.0
  -- 20240919163303:41) so documented client decoders apply unchanged.
  -- Built-ins qualified per cybersecurity F-1 (house fully-qualified tier,
  -- 20261215090000:11-24); search_path is pinned to '' above regardless.
  PERFORM realtime.send(
    pg_catalog.jsonb_build_object('old_record', v_old, 'record', v_new,
                       'operation', TG_OP,
                       'table', TG_TABLE_NAME, 'schema', TG_TABLE_SCHEMA),
    TG_OP,             -- event name: INSERT / UPDATE / DELETE
    'posts-feed',      -- private channel topic
    true               -- private
  );
  RETURN NULL;
END;
$$;

-- Trigger functions are callable via PostgREST RPC if EXECUTE stays public:
-- revoke it (trigger execution runs as the function owner, unaffected).
REVOKE EXECUTE ON FUNCTION public.posts_feed_broadcast() FROM PUBLIC, anon, authenticated;

-- 2. Trigger (drop-then-create = corpus idempotency convention).
DROP TRIGGER IF EXISTS posts_feed_broadcast ON public.posts;
CREATE TRIGGER posts_feed_broadcast
  AFTER INSERT OR UPDATE OR DELETE ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.posts_feed_broadcast();

-- 3. Subscriber authorization: topic-scoped authenticated-only SELECT policy on
-- realtime.messages
-- (docs authorization pattern; v2.76.0 has RLS on realtime.messages --
-- 20240523004032:19, 20241030150047:93; zero upstream default policies, so
-- this is the sole policy and anon is fail-closed by default-deny).
DROP POLICY IF EXISTS "Authenticated users can receive posts feed broadcasts" ON realtime.messages;
CREATE POLICY "Authenticated users can receive posts feed broadcasts"
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (topic = 'posts-feed');

COMMIT;
-- No NOTIFY pgrst needed: no PostgREST-exposed object changes.