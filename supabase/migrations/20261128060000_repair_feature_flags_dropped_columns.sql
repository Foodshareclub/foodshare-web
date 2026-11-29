-- ============================================================================
-- Repair get_user_feature_flags after the dead-column sweep.
--
-- 20261108260000_drop_dead_columns.sql dropped feature_flags.target_platforms,
-- feature_flags.min_app_version and feature_flags.disabled_at. PostgreSQL
-- records dependencies for parsed SQL bodies, but a PL/pgSQL body is stored as
-- text: its column references are resolved the first time the function runs.
-- The drop therefore succeeded while leaving this function broken, and every
-- GET /functions/v1/api-v1-feature-flags answered:
--
--   500 SERVER_ERROR "Failed to retrieve feature flags"
--   ERROR: column "target_platforms" does not exist
--
-- The body is rebuilt from the columns the table still has. Platform targeting
-- and per-platform minimum versions disappear with the columns that carried
-- them; rollout percentage, target segments, per-user overrides, expiry and
-- config are unchanged. The signature is unchanged, so existing grants and
-- callers keep working.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.get_user_feature_flags(
  p_user_id uuid,
  p_platform text DEFAULT 'unknown'::text,
  p_app_version text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_flags jsonb := '{}'::jsonb;
  v_flag record;
  v_override record;
  v_is_enabled boolean;
  v_user_hash integer;
  v_user_segments text[];
BEGIN
  -- Get deterministic hash for rollout (0-99)
  v_user_hash := abs(hashtext(p_user_id::text)) % 100;

  -- Get user segments (could be extended with actual segment logic)
  -- For now, just check if user is "new" (created in last 30 days)
  SELECT ARRAY_AGG(segment)
  INTO v_user_segments
  FROM (
    SELECT 'new_user' AS segment
    FROM profiles
    WHERE id = p_user_id
      AND created_time > NOW() - INTERVAL '30 days'
    UNION ALL
    SELECT 'all' AS segment
  ) segments;

  -- Process each flag (using existing flag_key column)
  FOR v_flag IN
    SELECT
      flag_key,
      display_name,
      enabled,
      rollout_percentage,
      target_segments,
      config,
      metadata
    FROM feature_flags
    WHERE (expires_at IS NULL OR expires_at > NOW())
    ORDER BY flag_key
  LOOP
    -- Check for override first
    SELECT * INTO v_override
    FROM feature_flag_overrides
    WHERE user_id = p_user_id
      AND flag_key = v_flag.flag_key
      AND (expires_at IS NULL OR expires_at > NOW());

    IF v_override IS NOT NULL THEN
      v_is_enabled := v_override.enabled;
    ELSE
      -- Check if flag is enabled
      v_is_enabled := v_flag.enabled;

      -- Check rollout percentage
      IF v_is_enabled AND v_flag.rollout_percentage < 100 THEN
        v_is_enabled := v_user_hash < v_flag.rollout_percentage;
      END IF;

      -- Check user segments (using target_segments from existing table)
      IF v_is_enabled AND v_flag.target_segments IS NOT NULL AND array_length(v_flag.target_segments, 1) > 0 THEN
        v_is_enabled := v_flag.target_segments && v_user_segments;
      END IF;
    END IF;

    -- Add to result
    v_flags := v_flags || jsonb_build_object(
      v_flag.flag_key,
      jsonb_build_object(
        'enabled', v_is_enabled,
        'config', CASE WHEN v_is_enabled THEN COALESCE(v_flag.config, '{}'::jsonb) ELSE '{}'::jsonb END
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'flags', v_flags,
    'context', jsonb_build_object(
      'platform', p_platform,
      'appVersion', p_app_version,
      'userHash', v_user_hash
    ),
    'meta', jsonb_build_object(
      'timestamp', NOW(),
      'refreshAfter', 300,
      'cacheTTL', 60
    )
  );
END;
$$;

COMMIT;
