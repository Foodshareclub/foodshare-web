-- These SECURITY DEFINER functions operate across recipients. Only the
-- scheduler and service handler should read, acknowledge or purge batches.
REVOKE EXECUTE ON FUNCTION
  public.get_pending_digest_notifications(text, integer),
  public.mark_digest_notifications_sent(uuid[]),
  public.cleanup_old_digest_queue(integer),
  public.process_notification_digest(),
  public.trigger_digest_edge_function(text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.get_pending_digest_notifications(text, integer),
  public.mark_digest_notifications_sent(uuid[]),
  public.cleanup_old_digest_queue(integer),
  public.process_notification_digest(),
  public.trigger_digest_edge_function(text)
TO postgres, service_role;

-- Resolve current consent once per recipient/category/channel before the
-- batch limit, so muted rows cannot starve other recipients. Rows without
-- a recorded channel have no evidence of the intended destination.
CREATE OR REPLACE FUNCTION public.get_pending_digest_notifications(
  p_frequency text, p_limit integer DEFAULT 100
) RETURNS TABLE(user_id uuid, items jsonb, item_count integer)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  WITH due AS MATERIALIZED (
    SELECT q.*, q.data->>'digestChannel' AS channel
    FROM public.notification_digest_queue q
    WHERE q.frequency = p_frequency AND q.status = 'pending'
      AND q.scheduled_for <= now()
      AND q.data->>'digestChannel' IN ('email','push','sms','telegram','in_app')
  ), decisions AS MATERIALIZED (
    SELECT d.*, public.should_send_notification(d.user_id, d.category::text, d.channel) AS pref
    FROM (SELECT DISTINCT user_id, category, channel FROM due) d
  )
  SELECT q.user_id, jsonb_agg(jsonb_build_object(
    'id', q.id, 'type', q.notification_type, 'category', q.category,
    'title', q.title, 'body', q.body, 'data', q.data, 'created_at', q.created_at
  ) ORDER BY q.created_at DESC), count(*)::integer
  FROM due q JOIN decisions d USING (user_id, category, channel)
  WHERE d.pref->>'send' = 'true' AND d.pref->>'frequency' = p_frequency
  GROUP BY q.user_id, q.channel
  ORDER BY min(q.scheduled_for), q.user_id, q.channel
  LIMIT least(greatest(p_limit, 0), 100);
$$;
