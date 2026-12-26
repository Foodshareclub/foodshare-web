CREATE OR REPLACE FUNCTION public.should_send_notification(p_user_id uuid, p_category text, p_channel text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_settings notification_settings%ROWTYPE;
  v_pref notification_preferences%ROWTYPE;
  v_result jsonb;
  v_now timestamptz := now();
  v_current_time time;
  v_local_now timestamp;
  v_zone text;
  v_in_quiet_hours boolean := false;
  v_quiet_end timestamptz;
BEGIN
  -- Get global settings
  SELECT * INTO v_settings
  FROM notification_settings
  WHERE user_id = p_user_id;

  -- If no settings, initialize defaults
  IF v_settings IS NULL THEN
    PERFORM init_notification_preferences(p_user_id);
    SELECT * INTO v_settings FROM notification_settings WHERE user_id = p_user_id;
  END IF;

  -- Check DND mode
  IF v_settings.dnd_enabled AND v_settings.dnd_until > v_now THEN
    RETURN jsonb_build_object(
      'send', false,
      'reason', 'dnd_active',
      'resume_at', v_settings.dnd_until
    );
  END IF;

  -- Check master channel switch
  IF p_channel = 'push' AND NOT v_settings.push_enabled THEN
    RETURN jsonb_build_object('send', false, 'reason', 'push_disabled');
  END IF;
  IF p_channel = 'email' AND NOT v_settings.email_enabled THEN
    RETURN jsonb_build_object('send', false, 'reason', 'email_disabled');
  END IF;
  IF p_channel = 'sms' AND NOT v_settings.sms_enabled THEN
    RETURN jsonb_build_object('send', false, 'reason', 'sms_disabled');
  END IF;

  -- Get category preference
  SELECT * INTO v_pref
  FROM notification_preferences
  WHERE user_id = p_user_id
    AND category = p_category::notification_category
    AND channel = p_channel::notification_channel;

  -- If no preference, allow by default (except marketing)
  IF v_pref IS NULL THEN
    IF p_category = 'marketing' THEN
      RETURN jsonb_build_object('send', false, 'reason', 'marketing_not_opted_in');
    END IF;
    RETURN jsonb_build_object('send', true, 'frequency', 'instant');
  END IF;

  -- Check if category is enabled
  IF NOT v_pref.enabled THEN
    RETURN jsonb_build_object('send', false, 'reason', 'category_disabled');
  END IF;

  -- Check frequency
  IF v_pref.frequency = 'never' THEN
    RETURN jsonb_build_object('send', false, 'reason', 'frequency_never');
  END IF;

  -- Check quiet hours (use preference override or global)
  DECLARE
    v_qh_enabled boolean := COALESCE(v_pref.quiet_hours_enabled, v_settings.quiet_hours_enabled);
    v_qh_start time := COALESCE(v_pref.quiet_hours_start, v_settings.quiet_hours_start);
    v_qh_end time := COALESCE(v_pref.quiet_hours_end, v_settings.quiet_hours_end);
  BEGIN
    IF v_qh_enabled THEN
      -- Evaluate wall-clock preferences in the recipient's zone. Resolve
      -- the end separately so a DST transition can change the offset.
      v_zone := COALESCE(NULLIF(btrim(v_settings.timezone), ''), 'UTC');
      BEGIN
        v_local_now := v_now AT TIME ZONE v_zone;
      EXCEPTION WHEN invalid_parameter_value OR datetime_field_overflow THEN
        v_zone := 'UTC';
        v_local_now := v_now AT TIME ZONE v_zone;
      END;
      v_current_time := v_local_now::time;

      -- Handle overnight quiet hours (e.g., 22:00 - 08:00)
      IF v_qh_start > v_qh_end THEN
        v_in_quiet_hours := v_current_time >= v_qh_start OR v_current_time < v_qh_end;
      ELSE
        v_in_quiet_hours := v_current_time >= v_qh_start AND v_current_time < v_qh_end;
      END IF;

      IF v_in_quiet_hours AND p_category != 'system' THEN
        -- Calculate when quiet hours end
        IF v_qh_start > v_qh_end AND v_current_time >= v_qh_start THEN
          v_quiet_end := (v_local_now::date + 1 + v_qh_end) AT TIME ZONE v_zone;
        ELSE
          v_quiet_end := (v_local_now::date + v_qh_end) AT TIME ZONE v_zone;
        END IF;

        RETURN jsonb_build_object(
          'send', false,
          'reason', 'quiet_hours',
          'schedule_for', v_quiet_end,
          'frequency', v_pref.frequency
        );
      END IF;
    END IF;
  END;

  -- All checks passed
  RETURN jsonb_build_object(
    'send', true,
    'frequency', v_pref.frequency
  );
END;
$$;
