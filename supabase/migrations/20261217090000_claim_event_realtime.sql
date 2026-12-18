-- Migration: claim-event realtime notifications (t_09e1a00f)
--
-- Acceptance: claim creation/accept/decline pushes realtime to donor+recipient;
-- push notification fallback; tested both platforms.
--
-- Defects fixed (proven against origin/main corpus):
--
-- 1. user_notifications_type_check (baseline 20260128195318) allows only:
--    new_message, post_claimed, post_arranged, review_received, review_reminder,
--    post_expiring, nearby_post, welcome, system.
--    notify_new_interest() emits type 'interest' and notify_post_arranged()
--    emits 'transaction_complete' — neither is in the CHECK, so those INSERTs
--    raise 23514 and claim creation/accept produce NO realtime rows at all.
--
-- 2. cancel_arrangement() (decline) writes no user_notifications rows — only
--    post_activity_logs — so decline never reaches the other party's realtime
--    subscription (both platforms subscribe to user_notifications INSERTs:
--    web NotificationCenter postgres_changes, app RealtimeChannelManager).
--
-- 3. Vocabulary mismatch: the app NotificationType enum, PushNotificationType,
--    and web src/lib/notifications/types.ts all decode arrangement_request /
--    arrangement_confirmed / arrangement_cancelled. The claim lifecycle is
--    standardised on that vocabulary here (additive CHECK widening; existing
--    members kept for legacy rows and the web NotificationCenter URL map).
--
-- Push fallback coverage after this migration:
--   creation -> owner row (arrangement_request) + app client push on createRoom
--   accept   -> both-party rows (arrangement_confirmed) + app push on arrange
--   decline  -> both-party rows (arrangement_cancelled) + app push on cancel
--   web/browser fallback: NotificationCenter browser notification fires on the
--   realtime INSERT for all three events.

-- 0. Realtime publication membership. The sibling chat-realtime migration
--    (20261217080000) proved the corpus carries no supabase_realtime
--    publication and that postgres_changes delivers nothing without explicit
--    membership. Both platforms subscribe to user_notifications INSERTs
--    (web NotificationCenter, app RealtimeChannelManager); RLS already scopes
--    reads to the recipient ("Users can view own notifications"). Idempotent
--    re-apply, same guard idiom as the sibling migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'user_notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.user_notifications;
  END IF;
END
$$;

-- 1. Widen the type CHECK additively (existing 9 members kept).
ALTER TABLE public.user_notifications DROP CONSTRAINT IF EXISTS user_notifications_type_check;

ALTER TABLE public.user_notifications
  ADD CONSTRAINT user_notifications_type_check
  CHECK ((type = ANY (ARRAY[
    'new_message'::text, 'post_claimed'::text, 'post_arranged'::text,
    'review_received'::text, 'review_reminder'::text, 'post_expiring'::text,
    'nearby_post'::text, 'welcome'::text, 'system'::text,
    'arrangement_request'::text, 'arrangement_confirmed'::text,
    'arrangement_cancelled'::text
  ])));

-- 2. Claim creation: rooms INSERT -> notify the donor (sharer).
--    Full-body replacement of the baseline definer; only the type literal
--    changes ('interest' -> 'arrangement_request').
CREATE OR REPLACE FUNCTION public.notify_new_interest() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_requester_name TEXT;
  v_post_name TEXT;
BEGIN
  -- Only notify if there's a post associated
  IF NEW.post_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Don't notify if sharer is the requester
  IF NEW.sharer = NEW.requester THEN
    RETURN NEW;
  END IF;

  -- Get requester name
  SELECT nickname INTO v_requester_name
  FROM profiles
  WHERE id = NEW.requester;

  -- Get post name
  SELECT post_name INTO v_post_name
  FROM posts
  WHERE id = NEW.post_id;

  -- Notify the sharer
  INSERT INTO user_notifications (
    id,
    recipient_id,
    actor_id,
    type,
    title,
    body,
    post_id,
    room_id,
    data,
    is_read,
    created_at
  ) VALUES (
    gen_random_uuid(),
    NEW.sharer,
    NEW.requester,
    'arrangement_request',
    COALESCE(v_requester_name, 'Someone') || ' is interested',
    'Interested in: ' || COALESCE(v_post_name, 'your item'),
    NEW.post_id,
    NEW.id,
    jsonb_build_object(
      'room_id', NEW.id,
      'post_id', NEW.post_id,
      'post_name', v_post_name,
      'requester_name', v_requester_name
    ),
    FALSE,
    NOW()
  )
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.notify_new_interest() IS 'Creates arrangement_request notification for the donor when a claim (room) is created on their post';

-- 3. Claim accept: posts.is_arranged false->true -> notify both parties.
--    Full-body replacement of the baseline definer; only the type literal
--    changes ('transaction_complete' -> 'arrangement_confirmed').
CREATE OR REPLACE FUNCTION public.notify_post_arranged() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_sharer_id UUID;
  v_sharer_name TEXT;
  v_receiver_name TEXT;
BEGIN
  -- Only trigger when is_arranged changes to TRUE
  IF NOT NEW.is_arranged OR OLD.is_arranged THEN
    RETURN NEW;
  END IF;

  -- Get sharer info
  v_sharer_id := NEW.profile_id;
  SELECT nickname INTO v_sharer_name
  FROM profiles
  WHERE id = v_sharer_id;

  -- Get receiver name
  SELECT nickname INTO v_receiver_name
  FROM profiles
  WHERE id = NEW.post_arranged_to;

  -- Notify the receiver that they got the item
  IF NEW.post_arranged_to IS NOT NULL AND NEW.post_arranged_to != v_sharer_id THEN
    INSERT INTO user_notifications (
      id,
      recipient_id,
      actor_id,
      type,
      title,
      body,
      post_id,
      data,
      is_read,
      created_at
    ) VALUES (
      gen_random_uuid(),
      NEW.post_arranged_to,
      v_sharer_id,
      'arrangement_confirmed',
      'You received: ' || NEW.post_name,
      COALESCE(v_sharer_name, 'Someone') || ' shared this item with you',
      NEW.id,
      jsonb_build_object(
        'post_id', NEW.id,
        'post_name', NEW.post_name,
        'sharer_id', v_sharer_id,
        'sharer_name', v_sharer_name
      ),
      FALSE,
      NOW()
    )
    ON CONFLICT DO NOTHING;
  END IF;

  -- Notify the sharer that the arrangement is confirmed
  INSERT INTO user_notifications (
    id,
    recipient_id,
    actor_id,
    type,
    title,
    body,
    post_id,
    data,
    is_read,
    created_at
  ) VALUES (
    gen_random_uuid(),
    v_sharer_id,
    NEW.post_arranged_to,
    'arrangement_confirmed',
    'Item shared: ' || NEW.post_name,
    'Your item was shared with ' || COALESCE(v_receiver_name, 'someone'),
    NEW.id,
    jsonb_build_object(
      'post_id', NEW.id,
      'post_name', NEW.post_name,
      'receiver_id', NEW.post_arranged_to,
      'receiver_name', v_receiver_name
    ),
    FALSE,
    NOW()
  )
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.notify_post_arranged() IS 'Creates arrangement_confirmed notifications for both parties when a post is arranged (claim accepted)';

-- 4. Claim decline: posts.is_arranged true->false -> notify both parties.
--    NEW trigger; cancel_arrangement() previously wrote no notification rows.
--    OLD.post_arranged_to still holds the counterparty inside the AFTER
--    trigger even though the same UPDATE nulls the column.
CREATE OR REPLACE FUNCTION public.notify_arrangement_cancelled() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_sharer_name TEXT;
  v_requester_name TEXT;
BEGIN
  -- Only when an arrangement is lifted, with a real counterparty
  IF OLD.post_arranged_to IS NULL OR OLD.post_arranged_to = OLD.profile_id THEN
    RETURN OLD;
  END IF;

  SELECT nickname INTO v_sharer_name
  FROM profiles
  WHERE id = OLD.profile_id;

  SELECT nickname INTO v_requester_name
  FROM profiles
  WHERE id = OLD.post_arranged_to;

  -- Notify the donor (sharer) that the arrangement was cancelled
  INSERT INTO user_notifications (
    id,
    recipient_id,
    actor_id,
    type,
    title,
    body,
    post_id,
    data,
    is_read,
    created_at
  ) VALUES (
    gen_random_uuid(),
    OLD.profile_id,
    OLD.post_arranged_to,
    'arrangement_cancelled',
    'Arrangement cancelled: ' || OLD.post_name,
    COALESCE(v_requester_name, 'Someone') || ' cancelled the arrangement for ' || OLD.post_name,
    OLD.id,
    jsonb_build_object(
      'post_id', OLD.id,
      'post_name', OLD.post_name,
      'cancelled_by', OLD.post_arranged_to
    ),
    FALSE,
    NOW()
  )
  ON CONFLICT DO NOTHING;

  -- Notify the arranged party (recipient)
  INSERT INTO user_notifications (
    id,
    recipient_id,
    actor_id,
    type,
    title,
    body,
    post_id,
    data,
    is_read,
    created_at
  ) VALUES (
    gen_random_uuid(),
    OLD.post_arranged_to,
    OLD.profile_id,
    'arrangement_cancelled',
    'Arrangement cancelled: ' || OLD.post_name,
    COALESCE(v_sharer_name, 'The sharer') || ' cancelled the arrangement for ' || OLD.post_name,
    OLD.id,
    jsonb_build_object(
      'post_id', OLD.id,
      'post_name', OLD.post_name,
      'cancelled_by', OLD.profile_id
    ),
    FALSE,
    NOW()
  )
  ON CONFLICT DO NOTHING;

  RETURN OLD;
END;
$$;

COMMENT ON FUNCTION public.notify_arrangement_cancelled() IS 'Creates arrangement_cancelled notifications for both parties when an arrangement is cancelled (claim declined)';

CREATE TRIGGER trigger_notify_arrangement_cancelled
  AFTER UPDATE OF is_arranged ON public.posts
  FOR EACH ROW
  WHEN ((old.is_arranged = true) AND (new.is_arranged = false))
  EXECUTE FUNCTION public.notify_arrangement_cancelled();