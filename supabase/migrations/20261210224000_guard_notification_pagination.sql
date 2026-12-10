CREATE OR REPLACE FUNCTION public.get_paginated_notifications(p_user_id uuid, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_notifications JSONB;
  v_unread_count INTEGER;
  v_total_count INTEGER;
  v_has_more BOOLEAN;
BEGIN
  IF auth.uid() IS NULL OR p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Notification access denied' USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset < 0 THEN
    RAISE EXCEPTION 'Invalid notification pagination' USING ERRCODE = '22023';
  END IF;

  -- Get unread count (single query for all unread)
  SELECT COUNT(*)
  INTO v_unread_count
  FROM user_notifications
  WHERE recipient_id = p_user_id
    AND is_read = FALSE;

  -- Get total count for this user
  SELECT COUNT(*)
  INTO v_total_count
  FROM user_notifications
  WHERE recipient_id = p_user_id;

  -- Get paginated notifications with actor profile
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', n.id,
      'recipient_id', n.recipient_id,
      'actor_id', n.actor_id,
      'type', n.type,
      'title', n.title,
      'body', n.body,
      'post_id', n.post_id,
      'room_id', n.room_id,
      'review_id', n.review_id,
      'data', n.data,
      'is_read', n.is_read,
      'read_at', n.read_at,
      'created_at', n.created_at,
      'updated_at', n.updated_at,
      -- Include actor profile
      'actor_profile', CASE
        WHEN n.actor_id IS NOT NULL THEN (
          SELECT jsonb_build_object(
            'id', p.id,
            'nickname', p.nickname,
            'avatar_url', p.avatar_url
          )
          FROM profiles p
          WHERE p.id = n.actor_id
        )
        ELSE NULL
      END
    ) ORDER BY n.created_at DESC, n.id DESC
  ), '[]'::jsonb)
  INTO v_notifications
  FROM (
    SELECT *
    FROM user_notifications
    WHERE recipient_id = p_user_id
    ORDER BY created_at DESC, id DESC
    LIMIT p_limit
    OFFSET p_offset
  ) n;

  -- Calculate if there are more pages
  v_has_more := (p_offset::bigint + p_limit) < v_total_count;

  RETURN jsonb_build_object(
    'notifications', v_notifications,
    'unread_count', v_unread_count,
    'total_count', v_total_count,
    'has_more', v_has_more
  );
END;
$$;
