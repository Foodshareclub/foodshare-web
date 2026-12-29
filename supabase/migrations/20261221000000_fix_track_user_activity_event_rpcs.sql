-- Repair track_user_activity / track_user_event after the 20261108260000
-- dropped-column wave, and unpin both from
-- scripts/fixtures/function-write-columns-pinned.json.
--
-- Governance: 20261125005000 deferred ~75 callable (non-trigger) functions
-- that still name dropped columns: "Removing the column there changes what
-- the function returns, which is a product decision, so they are pinned ...
-- rather than rewritten blind." These two RPCs are the api-v1-metrics
-- funnel: handleTrackEvent / handleTrackBatchEvents call track_user_activity
-- FIRST and short-circuit with { tracked: false } on error, so POST /event
-- and /events persisted nothing end-to-end after the column drop.
--
-- Decision (t_95c58dad): DROP the branches that name dropped columns; do
-- NOT repurpose them. The columns were dropped estate-wide as "analytics
-- aggregates nothing computes" (20261108260000); repurposing would
-- resurrect dead aggregates against that decision, and no consumer reads
-- them. Event-grain data is preserved: every event still lands in
-- user_events (the analytics funnel, monthly-partitioned since
-- 20261218020000), which the HTTP handler path feeds directly.
--
-- Preserved verbatim: signatures, return shapes (void / jsonb
-- {success, eventId, eventType}), SECURITY DEFINER + SET search_path
-- 'public', EXECUTE grants (CREATE OR REPLACE keeps ACLs and comments), and
-- the fire-and-forget EXCEPTION wrapper around track_user_event's summary
-- block.
--
-- Behaviour change: track_user_activity failed on EVERY call since
-- 2026-11-08 (its first statement named first_activity_at), and
-- track_user_event's summary block silently skipped on every call (the
-- upsert raised inside the swallowed EXCEPTION). Now every call stamps
-- last_activity_at / updated_at and increments the four surviving counters
-- (activity types view/save/message/share_complete; event types
-- listing_view/listing_save/message_sent/share_complete). The dropped-
-- column aggregates (category browsing, search counting/terms, searched
-- locations, hour histogram, first-activity stamp) have no surviving
-- target and are gone from the summary; those events still land in
-- user_events.
--
-- Unpinned in this commit: the two fixture entries (both functions no
-- longer offend), and three contract-drift DEAD_COLUMN_KEYS pins
-- (user_activity_summary.listings_viewed / .messages_initiated /
-- .shares_completed) -- the replacement bodies name those columns in a
-- post-baseline file, so the pin's reverse-check contract demands the drop
-- (t_36cfde38 precedent).

CREATE OR REPLACE FUNCTION public.track_user_activity(p_user_id uuid, p_activity_type text, p_data jsonb DEFAULT '{}'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  -- Ensure user exists in activity summary; every call stamps the last
  -- activity timestamp regardless of type.
  INSERT INTO user_activity_summary (user_id, last_activity_at)
  VALUES (p_user_id, NOW())
  ON CONFLICT (user_id) DO UPDATE SET
    last_activity_at = NOW(),
    updated_at = NOW();

  -- Increment the personalization counters whose columns survive
  -- 20261108260000. Activity types whose summary columns were dropped
  -- keep the timestamp only; their events land in user_events via the
  -- caller.
  CASE p_activity_type
    WHEN 'view' THEN
      UPDATE user_activity_summary SET
        listings_viewed = listings_viewed + 1
      WHERE user_id = p_user_id;

    WHEN 'save' THEN
      UPDATE user_activity_summary SET
        listings_saved = listings_saved + 1
      WHERE user_id = p_user_id;

    WHEN 'message' THEN
      UPDATE user_activity_summary SET
        messages_initiated = messages_initiated + 1
      WHERE user_id = p_user_id;

    WHEN 'share_complete' THEN
      UPDATE user_activity_summary SET
        shares_completed = shares_completed + 1
      WHERE user_id = p_user_id;

    ELSE
      -- Unknown activity type - just the timestamp above.
      NULL;
  END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION public.track_user_event(p_user_id uuid, p_event_type text, p_data jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_event_id uuid;
BEGIN
  -- Insert event
  INSERT INTO user_events (user_id, event_type, event_data)
  VALUES (p_user_id, p_event_type, p_data)
  RETURNING id INTO v_event_id;

  -- Update user_activity_summary
  -- This is a fire-and-forget update, errors are ignored
  BEGIN
    -- Ensure user exists in activity summary; every event stamps the last
    -- activity timestamp regardless of type.
    INSERT INTO user_activity_summary (user_id, last_activity_at)
    VALUES (p_user_id, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      last_activity_at = NOW(),
      updated_at = NOW();

    -- Update the personalization counters whose columns survive
    -- 20261108260000. Event types whose summary columns were dropped keep
    -- the timestamp only; the event itself lands above in user_events.
    CASE p_event_type
      WHEN 'listing_view' THEN
        UPDATE user_activity_summary SET
          listings_viewed = listings_viewed + 1
        WHERE user_id = p_user_id;

      WHEN 'listing_save' THEN
        UPDATE user_activity_summary SET
          listings_saved = listings_saved + 1
        WHERE user_id = p_user_id;

      WHEN 'message_sent' THEN
        UPDATE user_activity_summary SET
          messages_initiated = messages_initiated + 1
        WHERE user_id = p_user_id;

      WHEN 'share_complete' THEN
        UPDATE user_activity_summary SET
          shares_completed = shares_completed + 1
        WHERE user_id = p_user_id;

      ELSE
        NULL; -- Unknown event type, just log it
    END CASE;
  EXCEPTION WHEN OTHERS THEN
    -- Ignore errors in activity summary update
    NULL;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'eventId', v_event_id,
    'eventType', p_event_type
  );
END;
$$;