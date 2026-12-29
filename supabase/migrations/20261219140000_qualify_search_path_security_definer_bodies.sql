-- Migration: schema-qualify every unqualified reference in the 27 SECURITY
--            DEFINER bodies still pinned to search_path='public', then re-pin
--            all 27 to SET search_path = ''.
--
-- Closes the F2 residual recorded by t_9f24751a (migration 20261215090000):
-- PostgreSQL searches the session's pg_temp FIRST for unqualified names
-- REGARDLESS of search_path (PG 17.11 empirical), so the 'public' pin left a
-- temp-table shadow vector open. With every reference schema-qualified and the
-- path pinned empty, qualified refs bypass search_path entirely and the
-- shadow vector is fully closed (the pin step's own header documents the
-- exploitability as low — PostgREST exposes no DDL — but this is the house
-- standard and the strictest pin).
--
-- Scope correction vs the card's "28": get_pending_digest_notifications(text,
-- integer) is EXCLUDED — 20261216201500_restrict_digest_operations.sql
-- already recreated it with a fully-qualified body pinned to '' (verified on
-- the corpus-applied scratch DB: proconfig search_path="", public.* refs,
-- public.should_send_notification qualified). Touching it again would be a
-- no-op; the actual residual set is 27.
--
-- Bodies were extracted from pg_get_functiondef on a corpus-applied scratch
-- PG 17.11 (full migration chain through origin/main) and ONLY qualified:
-- every public table reference and the public.get_edge_function_url() call
-- gained the public. prefix; net.http_post / vault.decrypted_secrets were
-- already qualified; all remaining identifiers are pg_catalog/builtins, which
-- resolve under an empty search_path. No logic, signature, default, ACL, or
-- trigger change. CREATE OR REPLACE preserves existing EXECUTE grants, so the
-- 20261215090000 revocations stay revoked and the live .rpc() call sites
-- (api-v1-localization, api-v1-notifications handlers) keep working.
--
-- Rollback: per function,
--   CREATE OR REPLACE FUNCTION <sig> ... (previous body) ...
--     SET search_path TO 'public';
-- i.e. re-apply the pre-migration pg_get_functiondef output.

BEGIN;

-- cleanup_old_audit_logs()
CREATE OR REPLACE FUNCTION public.cleanup_old_audit_logs()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  DELETE FROM public.email_audit_log
  WHERE created_at < NOW() - INTERVAL '1 year'
  AND severity = 'info'; -- Keep warning and critical longer

  DELETE FROM public.email_audit_log
  WHERE created_at < NOW() - INTERVAL '2 years'
  AND severity IN ('warning', 'critical');
END;
$function$;
ALTER FUNCTION public.cleanup_old_audit_logs() SET search_path = '';

-- cleanup_old_notifications()
CREATE OR REPLACE FUNCTION public.cleanup_old_notifications()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
    -- Delete delivered notifications older than 90 days
    DELETE FROM public.notification_delivery_log
    WHERE created_at < NOW() - INTERVAL '90 days'
        AND status = 'delivered';

    -- Delete failed notifications older than 30 days
    DELETE FROM public.notification_delivery_log
    WHERE created_at < NOW() - INTERVAL '30 days'
        AND status = 'failed';

    -- Delete old queue items
    DELETE FROM public.notification_queue
    WHERE created_at < NOW() - INTERVAL '30 days'
        AND status IN ('delivered', 'failed', 'cancelled');

    -- Delete sent digest items older than 7 days
    DELETE FROM public.notification_digest_queue
    WHERE created_at < NOW() - INTERVAL '7 days'
        AND status = 'sent';

    -- Delete read in-app notifications older than 30 days
    DELETE FROM public.in_app_notifications
    WHERE read_at < NOW() - INTERVAL '30 days';

    -- Delete expired email suppressions
    DELETE FROM public.email_suppressions
    WHERE expires_at IS NOT NULL
        AND expires_at < NOW();
END;
$function$;
ALTER FUNCTION public.cleanup_old_notifications() SET search_path = '';

-- email_template_version_trigger()
CREATE OR REPLACE FUNCTION public.email_template_version_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  IF OLD.html_content IS DISTINCT FROM NEW.html_content
     OR OLD.subject IS DISTINCT FROM NEW.subject
     OR OLD.text_content IS DISTINCT FROM NEW.text_content
     OR OLD.variables IS DISTINCT FROM NEW.variables THEN
    INSERT INTO public.email_template_versions (
      template_id, version, subject, html_content, text_content, variables, changed_by
    ) VALUES (
      OLD.id, OLD.version, OLD.subject, OLD.html_content, OLD.text_content, OLD.variables, NEW.updated_by
    );
    NEW.version = OLD.version + 1;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.email_template_version_trigger() SET search_path = '';

-- get_audit_stats(integer)
CREATE OR REPLACE FUNCTION public.get_audit_stats(hours integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 AS $function$
  SELECT jsonb_build_object(
    'total_events', COUNT(*),
    'by_severity', jsonb_object_agg(
      severity,
      severity_count
    ),
    'by_event_type', (
      SELECT jsonb_object_agg(event_type, event_count)
      FROM (
        SELECT event_type, COUNT(*) as event_count
        FROM public.email_audit_log
        WHERE created_at > NOW() - (hours || ' hours')::INTERVAL
        GROUP BY event_type
        ORDER BY event_count DESC
        LIMIT 10
      ) top_events
    ),
    'critical_count', (
      SELECT COUNT(*)
      FROM public.email_audit_log
      WHERE severity = 'critical'
      AND created_at > NOW() - (hours || ' hours')::INTERVAL
    )
  )
  FROM (
    SELECT severity, COUNT(*) as severity_count
    FROM public.email_audit_log
    WHERE created_at > NOW() - (hours || ' hours')::INTERVAL
    GROUP BY severity
  ) severity_stats;
$function$;
ALTER FUNCTION public.get_audit_stats(integer) SET search_path = '';

-- get_email_dashboard_stats_v2()
CREATE OR REPLACE FUNCTION public.get_email_dashboard_stats_v2()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 AS $function$
DECLARE
  v_result jsonb;
  v_today date := CURRENT_DATE;
  v_30_days_ago date := CURRENT_DATE - INTERVAL '30 days';
  v_7_days_ago date := CURRENT_DATE - INTERVAL '7 days';
BEGIN
  SELECT jsonb_build_object(
    -- Overall metrics (30 days)
    'totalSent', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status != 'queued'
    ), 0),
    'totalDelivered', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status IN ('delivered', 'opened', 'clicked')
    ), 0),
    'totalOpened', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status IN ('opened', 'clicked')
    ), 0),
    'totalClicked', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status = 'clicked'
    ), 0),
    'totalBounced', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status = 'bounced'
    ), 0),
    'totalFailed', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status = 'failed'
    ), 0),
    'totalComplained', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago AND status = 'complained'
    ), 0),

    -- Today's metrics
    'sentToday', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log
      WHERE queued_at >= v_today AND status != 'queued'
    ), 0),

    -- Queue status
    'queuePending', COALESCE((
      SELECT COUNT(*) FROM public.email_delivery_log WHERE status = 'queued'
    ), 0),

    -- Subscriber counts
    'totalSubscribers', COALESCE((
      SELECT COUNT(DISTINCT user_id) FROM public.notification_preferences
      WHERE channel = 'email' AND enabled = true
    ), 0),
    'activeSubscribers', COALESCE((
      SELECT COUNT(DISTINCT np.user_id) FROM public.notification_preferences np
      JOIN public.profiles p ON p.id = np.user_id
      WHERE np.channel = 'email' AND np.enabled = true
    ), 0),

    -- Provider stats (today)
    'providers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'provider', provider,
        'requestsTotal', requests_total,
        'requestsSuccess', requests_success,
        'requestsFailed', requests_failed,
        'emailsSent', emails_sent,
        'emailsDelivered', emails_delivered,
        'emailsOpened', emails_opened,
        'emailsClicked', emails_clicked,
        'emailsBounced', emails_bounced,
        'successRate', CASE WHEN requests_total > 0
          THEN ROUND((requests_success::numeric / requests_total) * 100, 1)
          ELSE 100 END,
        'avgLatencyMs', avg_latency_ms,
        'dailyQuotaUsed', emails_sent,
        'dailyQuotaLimit', daily_quota_limit
      ))
      FROM public.email_provider_stats
      WHERE date = v_today
    ), '[]'::jsonb),

    -- Provider stats (30 days aggregate)
    'providers30d', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'provider', provider,
        'emailsSent', total_sent,
        'emailsDelivered', total_delivered,
        'emailsOpened', total_opened,
        'emailsClicked', total_clicked,
        'emailsBounced', total_bounced,
        'successRate', CASE WHEN total_requests > 0
          THEN ROUND((total_success::numeric / total_requests) * 100, 1)
          ELSE 100 END
      ))
      FROM (
        SELECT
          provider,
          SUM(requests_total) as total_requests,
          SUM(requests_success) as total_success,
          SUM(emails_sent) as total_sent,
          SUM(emails_delivered) as total_delivered,
          SUM(emails_opened) as total_opened,
          SUM(emails_clicked) as total_clicked,
          SUM(emails_bounced) as total_bounced
        FROM public.email_provider_stats
        WHERE date >= v_30_days_ago
        GROUP BY provider
      ) agg
    ), '[]'::jsonb),

    -- Rates (30 days)
    'openRate', COALESCE((
      SELECT ROUND(
        (COUNT(*) FILTER (WHERE status IN ('opened', 'clicked'))::numeric /
         NULLIF(COUNT(*) FILTER (WHERE status IN ('delivered', 'opened', 'clicked')), 0)) * 100, 1
      )
      FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago
    ), 0),
    'clickRate', COALESCE((
      SELECT ROUND(
        (COUNT(*) FILTER (WHERE status = 'clicked')::numeric /
         NULLIF(COUNT(*) FILTER (WHERE status IN ('opened', 'clicked')), 0)) * 100, 1
      )
      FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago
    ), 0),
    'bounceRate', COALESCE((
      SELECT ROUND(
        (COUNT(*) FILTER (WHERE status = 'bounced')::numeric /
         NULLIF(COUNT(*) FILTER (WHERE status != 'queued'), 0)) * 100, 1
      )
      FROM public.email_delivery_log
      WHERE queued_at >= v_30_days_ago
    ), 0),

    -- Daily breakdown (last 7 days for chart)
    'dailyStats', COALESCE((
      SELECT jsonb_agg(daily_data ORDER BY day)
      FROM (
        SELECT
          queued_at::date as day,
          jsonb_build_object(
            'date', queued_at::date,
            'sent', COUNT(*) FILTER (WHERE status != 'queued'),
            'delivered', COUNT(*) FILTER (WHERE status IN ('delivered', 'opened', 'clicked')),
            'opened', COUNT(*) FILTER (WHERE status IN ('opened', 'clicked')),
            'clicked', COUNT(*) FILTER (WHERE status = 'clicked'),
            'bounced', COUNT(*) FILTER (WHERE status = 'bounced')
          ) as daily_data
        FROM public.email_delivery_log
        WHERE queued_at >= v_7_days_ago
        GROUP BY queued_at::date
      ) daily
    ), '[]'::jsonb),

    -- Email type breakdown
    'byType', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'type', email_type,
        'sent', cnt,
        'percentage', ROUND((cnt::numeric / NULLIF(total, 0)) * 100, 1)
      ))
      FROM (
        SELECT
          email_type,
          COUNT(*) as cnt,
          SUM(COUNT(*)) OVER () as total
        FROM public.email_delivery_log
        WHERE queued_at >= v_30_days_ago AND status != 'queued'
        GROUP BY email_type
      ) type_stats
    ), '[]'::jsonb),

    -- Recent campaigns
    'recentCampaigns', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', id,
        'name', name,
        'subject', subject,
        'sentAt', sent_at,
        'totalSent', total_sent,
        'totalOpened', total_opened,
        'totalClicked', total_clicked,
        'openRate', CASE WHEN total_sent > 0
          THEN ROUND((total_opened::numeric / total_sent) * 100, 1) ELSE 0 END,
        'clickRate', CASE WHEN total_opened > 0
          THEN ROUND((total_clicked::numeric / total_opened) * 100, 1) ELSE 0 END
      ) ORDER BY sent_at DESC)
      FROM public.newsletter_campaigns
      WHERE status = 'sent' AND sent_at >= v_30_days_ago
      LIMIT 5
    ), '[]'::jsonb),

    -- Metadata
    'generatedAt', now(),
    'periodStart', v_30_days_ago,
    'periodEnd', v_today

  ) INTO v_result;

  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.get_email_dashboard_stats_v2() SET search_path = '';

-- get_email_provider_health()
CREATE OR REPLACE FUNCTION public.get_email_provider_health()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 AS $function$
BEGIN
  RETURN (
    SELECT jsonb_agg(jsonb_build_object(
      'provider', s.provider,

      -- Today's stats
      'today', jsonb_build_object(
        'requests', COALESCE(t.requests_total, 0),
        'success', COALESCE(t.requests_success, 0),
        'failed', COALESCE(t.requests_failed, 0),
        'successRate', CASE WHEN COALESCE(t.requests_total, 0) > 0
          THEN ROUND((t.requests_success::numeric / t.requests_total) * 100, 1)
          ELSE 100 END,
        'avgLatencyMs', COALESCE(t.avg_latency_ms, 0),
        'sent', COALESCE(t.emails_sent, 0),
        'delivered', COALESCE(t.emails_delivered, 0),
        'opened', COALESCE(t.emails_opened, 0),
        'clicked', COALESCE(t.emails_clicked, 0),
        'bounced', COALESCE(t.emails_bounced, 0)
      ),

      -- This month's stats
      'month', jsonb_build_object(
        'requests', COALESCE(m.requests_total, 0),
        'success', COALESCE(m.requests_success, 0),
        'sent', COALESCE(m.emails_sent, 0),
        'delivered', COALESCE(m.emails_delivered, 0)
      ),

      -- Quotas
      'quota', jsonb_build_object(
        'dailyUsed', COALESCE(t.emails_sent, 0),
        'dailyLimit', COALESCE(t.daily_quota_limit, 500),
        'dailyRemaining', GREATEST(COALESCE(t.daily_quota_limit, 500) - COALESCE(t.emails_sent, 0), 0),
        'monthlyUsed', COALESCE(m.emails_sent, 0),
        'monthlyLimit', COALESCE(t.monthly_quota_limit, 15000),
        'monthlyRemaining', GREATEST(COALESCE(t.monthly_quota_limit, 15000) - COALESCE(m.emails_sent, 0), 0)
      ),

      -- Status
      'status', CASE
        WHEN COALESCE(t.requests_total, 0) = 0 THEN 'idle'
        WHEN COALESCE(t.requests_success, 0)::numeric / NULLIF(t.requests_total, 1) >= 0.95 THEN 'healthy'
        WHEN COALESCE(t.requests_success, 0)::numeric / NULLIF(t.requests_total, 1) >= 0.80 THEN 'degraded'
        ELSE 'unhealthy'
      END
    ))
    FROM (
      SELECT DISTINCT provider FROM public.email_provider_stats
      UNION
      SELECT unnest(ARRAY['resend', 'brevo', 'aws_ses', 'mailersend'])
    ) s
    LEFT JOIN public.email_provider_stats t ON t.provider = s.provider AND t.date = CURRENT_DATE
    LEFT JOIN (
      SELECT
        provider,
        SUM(requests_total) as requests_total,
        SUM(requests_success) as requests_success,
        SUM(emails_sent) as emails_sent,
        SUM(emails_delivered) as emails_delivered
      FROM public.email_provider_stats
      WHERE date >= DATE_TRUNC('month', CURRENT_DATE)
      GROUP BY provider
    ) m ON m.provider = s.provider
  );
END;
$function$;
ALTER FUNCTION public.get_email_provider_health() SET search_path = '';

-- get_email_template(text)
CREATE OR REPLACE FUNCTION public.get_email_template(p_slug text)
 RETURNS TABLE(id uuid, slug text, name text, category text, subject text, html_content text, text_content text, variables jsonb, metadata jsonb, version integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY SELECT et.id, et.slug, et.name, et.category, et.subject, et.html_content, et.text_content, et.variables, et.metadata, et.version
  FROM public.email_templates et WHERE et.slug = p_slug AND et.is_active = true LIMIT 1;
END;
$function$;
ALTER FUNCTION public.get_email_template(text) SET search_path = '';

-- get_email_template_history(uuid)
CREATE OR REPLACE FUNCTION public.get_email_template_history(p_template_id uuid)
 RETURNS TABLE(id uuid, version integer, subject text, changed_by uuid, changed_at timestamp with time zone, change_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY SELECT etv.id, etv.version, etv.subject::TEXT, etv.changed_by, etv.changed_at, etv.change_reason
  FROM public.email_template_versions etv WHERE etv.template_id = p_template_id ORDER BY etv.version DESC;
END;
$function$;
ALTER FUNCTION public.get_email_template_history(uuid) SET search_path = '';

-- get_or_translate(text,text,text)
CREATE OR REPLACE FUNCTION public.get_or_translate(p_source_text text, p_target_locale text, p_content_type text DEFAULT 'general'::text)
 RETURNS TABLE(translated_text text, cache_hit boolean, quality_score numeric, translation_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
DECLARE
    v_hash TEXT;
    v_result RECORD;
BEGIN
    v_hash := encode(sha256(p_source_text::bytea), 'hex');

    SELECT
        dct.id,
        dct.translated_text,
        dct.quality_score
    INTO v_result
    FROM public.dynamic_content_translations dct
    WHERE dct.content_hash = v_hash
      AND dct.target_locale = p_target_locale
      AND dct.expires_at > NOW();

    IF FOUND THEN
        UPDATE public.dynamic_content_translations
        SET hit_count = hit_count + 1, last_hit_at = NOW()
        WHERE id = v_result.id;

        RETURN QUERY SELECT v_result.translated_text, TRUE, v_result.quality_score, v_result.id;
    ELSE
        RETURN QUERY SELECT NULL::TEXT, FALSE, NULL::DECIMAL, NULL::UUID;
    END IF;
END;
$function$;
ALTER FUNCTION public.get_or_translate(text,text,text) SET search_path = '';

-- get_recent_critical_audit_events(integer)
CREATE OR REPLACE FUNCTION public.get_recent_critical_audit_events(hours integer DEFAULT 24)
 RETURNS TABLE(event_type text, user_id uuid, target_email text, action text, details jsonb, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 AS $function$
  SELECT event_type, user_id, target_email, action, details, created_at
  FROM public.email_audit_log
  WHERE severity = 'critical'
  AND created_at > NOW() - (hours || ' hours')::INTERVAL
  ORDER BY created_at DESC;
$function$;
ALTER FUNCTION public.get_recent_critical_audit_events(integer) SET search_path = '';

-- get_translations_batch(text[],text)
CREATE OR REPLACE FUNCTION public.get_translations_batch(p_texts text[], p_target_locale text)
 RETURNS TABLE(source_text text, translated_text text, quality_score numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY
  WITH text_hashes AS (
    SELECT 
      unnest(p_texts) AS src_text,
      encode(sha256(unnest(p_texts)::bytea), 'hex') AS content_hash
  )
  SELECT 
    th.src_text,
    dct.translated_text,
    dct.quality_score
  FROM text_hashes th
  LEFT JOIN public.dynamic_content_translations dct 
    ON dct.content_hash = th.content_hash
    AND dct.target_locale = p_target_locale
    AND dct.expires_at > NOW();
    
  -- Update hit counts for found translations (fire-and-forget)
  UPDATE public.dynamic_content_translations
  SET hit_count = hit_count + 1, last_hit_at = NOW()
  WHERE content_hash = ANY(
    SELECT encode(sha256(unnest(p_texts)::bytea), 'hex')
  )
  AND target_locale = p_target_locale
  AND expires_at > NOW();
END;
$function$;
ALTER FUNCTION public.get_translations_batch(text[],text) SET search_path = '';

-- get_unread_notification_count(uuid)
CREATE OR REPLACE FUNCTION public.get_unread_notification_count(p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
DECLARE
    v_count INTEGER;
BEGIN
    SELECT COUNT(*)::INTEGER INTO v_count
    FROM public.in_app_notifications
    WHERE user_id = p_user_id
        AND read_at IS NULL;

    RETURN v_count;
END;
$function$;
ALTER FUNCTION public.get_unread_notification_count(uuid) SET search_path = '';

-- get_untranslated_challenges(integer,integer)
CREATE OR REPLACE FUNCTION public.get_untranslated_challenges(p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS TABLE(id bigint, challenge_title text, challenge_description text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY
  SELECT c.id, c.challenge_title, c.challenge_description
  FROM public.challenges c
  WHERE c.challenge_published = true
    AND c.challenge_title IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.dynamic_content_translations dct
      WHERE dct.content_type = 'challenge'
        AND dct.source_text = c.challenge_title
        AND dct.target_locale = 'ru'
    )
  ORDER BY c.challenge_created_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$function$;
ALTER FUNCTION public.get_untranslated_challenges(integer,integer) SET search_path = '';

-- get_untranslated_forum_posts(integer,integer)
CREATE OR REPLACE FUNCTION public.get_untranslated_forum_posts(p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS TABLE(id bigint, forum_post_name text, forum_post_description text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY
  SELECT f.id, f.forum_post_name, f.forum_post_description
  FROM public.forum f
  WHERE f.forum_published = true
    AND f.forum_post_name IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.dynamic_content_translations dct
      WHERE dct.content_type = 'forum_post'
        AND dct.source_text = f.forum_post_name
        AND dct.target_locale = 'ru'
    )
  ORDER BY f.forum_post_created_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$function$;
ALTER FUNCTION public.get_untranslated_forum_posts(integer,integer) SET search_path = '';

-- get_untranslated_posts(integer,integer)
CREATE OR REPLACE FUNCTION public.get_untranslated_posts(p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS TABLE(id bigint, post_name text, post_description text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY
  SELECT p.id, p.post_name, p.post_description
  FROM public.posts p
  WHERE p.is_active = true
    AND p.post_name IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.dynamic_content_translations dct
      WHERE dct.content_type = 'post'
        AND dct.source_text = p.post_name
        AND dct.target_locale = 'ru'
    )
  ORDER BY p.created_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$function$;
ALTER FUNCTION public.get_untranslated_posts(integer,integer) SET search_path = '';

-- increment_email_provider_stats(text,boolean,integer)
CREATE OR REPLACE FUNCTION public.increment_email_provider_stats(p_provider text, p_success boolean, p_latency_ms integer DEFAULT 0)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  INSERT INTO public.email_provider_stats (
    provider, date, requests_total, requests_success, requests_failed,
    emails_sent, avg_latency_ms, total_latency_ms
  )
  VALUES (
    p_provider, CURRENT_DATE, 1,
    CASE WHEN p_success THEN 1 ELSE 0 END,
    CASE WHEN p_success THEN 0 ELSE 1 END,
    CASE WHEN p_success THEN 1 ELSE 0 END,
    p_latency_ms, p_latency_ms
  )
  ON CONFLICT (provider, date) DO UPDATE SET
    requests_total = email_provider_stats.requests_total + 1,
    requests_success = email_provider_stats.requests_success + CASE WHEN p_success THEN 1 ELSE 0 END,
    requests_failed = email_provider_stats.requests_failed + CASE WHEN p_success THEN 0 ELSE 1 END,
    emails_sent = email_provider_stats.emails_sent + CASE WHEN p_success THEN 1 ELSE 0 END,
    total_latency_ms = email_provider_stats.total_latency_ms + p_latency_ms,
    avg_latency_ms = CASE
      WHEN email_provider_stats.requests_total > 0
      THEN ((email_provider_stats.total_latency_ms + p_latency_ms) / (email_provider_stats.requests_total + 1))::integer
      ELSE p_latency_ms
    END,
    updated_at = now();
END;
$function$;
ALTER FUNCTION public.increment_email_provider_stats(text,boolean,integer) SET search_path = '';

-- is_blocked_by_user(uuid,uuid)
CREATE OR REPLACE FUNCTION public.is_blocked_by_user(p_user_id uuid, p_target_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 AS $function$
BEGIN
    -- Check both directions: if user blocked target OR target blocked user
    RETURN EXISTS (
        SELECT 1 FROM public.blocked_users
        WHERE (user_id = p_user_id AND blocked_user_id = p_target_user_id)
           OR (user_id = p_target_user_id AND blocked_user_id = p_user_id)
    );
END;
$function$;
ALTER FUNCTION public.is_blocked_by_user(uuid,uuid) SET search_path = '';

-- is_user_blocked(uuid,uuid)
CREATE OR REPLACE FUNCTION public.is_user_blocked(p_user_id uuid, p_target_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.blocked_users
        WHERE user_id = p_user_id
        AND blocked_user_id = p_target_user_id
    );
END;
$function$;
ALTER FUNCTION public.is_user_blocked(uuid,uuid) SET search_path = '';

-- list_email_templates(text)
CREATE OR REPLACE FUNCTION public.list_email_templates(p_category text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, slug text, name text, category text, subject text, variables jsonb, metadata jsonb, version integer, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 AS $function$
BEGIN
  RETURN QUERY SELECT et.id, et.slug, et.name, et.category, et.subject, et.variables, et.metadata, et.version, et.updated_at
  FROM public.email_templates et WHERE et.is_active = true AND (p_category IS NULL OR et.category = p_category) ORDER BY et.name;
END;
$function$;
ALTER FUNCTION public.list_email_templates(text) SET search_path = '';

-- mark_all_notifications_read(uuid)
CREATE OR REPLACE FUNCTION public.mark_all_notifications_read(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
    UPDATE public.in_app_notifications
    SET read_at = NOW()
    WHERE user_id = p_user_id
        AND read_at IS NULL;
END;
$function$;
ALTER FUNCTION public.mark_all_notifications_read(uuid) SET search_path = '';

-- mark_digest_notifications_sent(uuid[])
CREATE OR REPLACE FUNCTION public.mark_digest_notifications_sent(p_notification_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
    UPDATE public.notification_digest_queue
    SET
        status = 'sent',
        sent_at = NOW()
    WHERE id = ANY(p_notification_ids);
END;
$function$;
ALTER FUNCTION public.mark_digest_notifications_sent(uuid[]) SET search_path = '';

-- move_failed_email_to_dlq()
CREATE OR REPLACE FUNCTION public.move_failed_email_to_dlq()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  -- Only trigger when status changes to 'failed'
  IF NEW.status = 'failed' AND (OLD.status IS NULL OR OLD.status != 'failed') THEN
    INSERT INTO public.email_dead_letter_queue (
      recipient_email,
      email_type,
      template_name,
      template_data,
      failure_reason,
      failed_providers,
      last_error,
      created_at
    ) VALUES (
      NEW.recipient_email,
      NEW.email_type,
      NEW.template_name,
      NEW.template_data,
      COALESCE(NEW.last_error, 'email marked failed'),
      ARRAY['resend', 'brevo', 'mailersend', 'aws_ses']::text[], -- all attempted
      NEW.last_error,
      NOW()
    );
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.move_failed_email_to_dlq() SET search_path = '';

-- store_translation(text,text,text,text,numeric)
CREATE OR REPLACE FUNCTION public.store_translation(p_source_text text, p_translated_text text, p_target_locale text, p_content_type text DEFAULT 'general'::text, p_quality_score numeric DEFAULT 0.95)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
DECLARE
    v_hash TEXT;
    v_id UUID;
BEGIN
    v_hash := encode(sha256(p_source_text::bytea), 'hex');

    INSERT INTO public.dynamic_content_translations (
        content_hash, source_text, translated_text, target_locale,
        content_type, quality_score
    )
    VALUES (
        v_hash, p_source_text, p_translated_text, p_target_locale,
        p_content_type, p_quality_score
    )
    ON CONFLICT (content_hash, target_locale)
    DO UPDATE SET
        translated_text = EXCLUDED.translated_text,
        quality_score = EXCLUDED.quality_score,
        expires_at = NOW() + INTERVAL '90 days'
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$function$;
ALTER FUNCTION public.store_translation(text,text,text,text,numeric) SET search_path = '';

-- trigger_translate_challenge()
CREATE OR REPLACE FUNCTION public.trigger_translate_challenge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
DECLARE
  service_role_key TEXT;
  request_id BIGINT;
BEGIN
  -- Get service role key from vault
  SELECT decrypted_secret INTO service_role_key
  FROM vault.decrypted_secrets
  WHERE name = 'service_role_key'
  LIMIT 1;

  IF service_role_key IS NULL THEN
    service_role_key := current_setting('app.settings.service_role_key', true);
  END IF;

  SELECT net.http_post(
    url := public.get_edge_function_url() || '/localization/translate-batch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE(service_role_key, '')
    ),
    body := jsonb_build_object(
      'content_type', 'challenge',
      'content_id', NEW.id::text,
      'fields', jsonb_build_array(
        jsonb_build_object('name', 'title', 'text', COALESCE(NEW.challenge_title, '')),
        jsonb_build_object('name', 'description', 'text', COALESCE(NEW.challenge_description, ''))
      )
    )
  ) INTO request_id;

  RAISE LOG 'Translation triggered for challenge % (request_id: %)', NEW.id, request_id;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Translation trigger failed for challenge %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.trigger_translate_challenge() SET search_path = '';

-- trigger_translate_forum_post()
CREATE OR REPLACE FUNCTION public.trigger_translate_forum_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
DECLARE
  service_role_key TEXT;
  request_id BIGINT;
BEGIN
  -- Get service role key from vault
  SELECT decrypted_secret INTO service_role_key
  FROM vault.decrypted_secrets
  WHERE name = 'service_role_key'
  LIMIT 1;

  IF service_role_key IS NULL THEN
    service_role_key := current_setting('app.settings.service_role_key', true);
  END IF;

  SELECT net.http_post(
    url := public.get_edge_function_url() || '/localization/translate-batch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE(service_role_key, '')
    ),
    body := jsonb_build_object(
      'content_type', 'forum_post',
      'content_id', NEW.id::text,
      'fields', jsonb_build_array(
        jsonb_build_object('name', 'title', 'text', COALESCE(NEW.forum_post_name, '')),
        jsonb_build_object('name', 'description', 'text', COALESCE(NEW.forum_post_description, ''))
      )
    )
  ) INTO request_id;

  RAISE LOG 'Translation triggered for forum post % (request_id: %)', NEW.id, request_id;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Translation trigger failed for forum post %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.trigger_translate_forum_post() SET search_path = '';

-- trigger_translate_post()
CREATE OR REPLACE FUNCTION public.trigger_translate_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
DECLARE
  service_role_key TEXT;
  request_id BIGINT;
BEGIN
  -- Get service role key from vault
  SELECT decrypted_secret INTO service_role_key
  FROM vault.decrypted_secrets
  WHERE name = 'service_role_key'
  LIMIT 1;

  -- Skip if no key found (fallback to env)
  IF service_role_key IS NULL THEN
    service_role_key := current_setting('app.settings.service_role_key', true);
  END IF;

  -- Call translate-batch edge function (fire-and-forget)
  SELECT net.http_post(
    url := public.get_edge_function_url() || '/localization/translate-batch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || COALESCE(service_role_key, '')
    ),
    body := jsonb_build_object(
      'content_type', 'post',
      'content_id', NEW.id::text,
      'fields', jsonb_build_array(
        jsonb_build_object('name', 'title', 'text', COALESCE(NEW.post_name, '')),
        jsonb_build_object('name', 'description', 'text', COALESCE(NEW.post_description, ''))
      )
    )
  ) INTO request_id;

  RAISE LOG 'Translation triggered for post % (request_id: %)', NEW.id, request_id;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Log error but don't fail the transaction
  RAISE WARNING 'Translation trigger failed for post %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.trigger_translate_post() SET search_path = '';

-- update_email_provider_delivery_stats(text,text,date)
CREATE OR REPLACE FUNCTION public.update_email_provider_delivery_stats(p_provider text, p_status text, p_date date DEFAULT CURRENT_DATE)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 AS $function$
BEGIN
  INSERT INTO public.email_provider_stats (provider, date)
  VALUES (p_provider, p_date)
  ON CONFLICT (provider, date) DO UPDATE SET
    emails_delivered = email_provider_stats.emails_delivered + CASE WHEN p_status = 'delivered' THEN 1 ELSE 0 END,
    emails_opened = email_provider_stats.emails_opened + CASE WHEN p_status = 'opened' THEN 1 ELSE 0 END,
    emails_clicked = email_provider_stats.emails_clicked + CASE WHEN p_status = 'clicked' THEN 1 ELSE 0 END,
    emails_bounced = email_provider_stats.emails_bounced + CASE WHEN p_status = 'bounced' THEN 1 ELSE 0 END,
    emails_complained = email_provider_stats.emails_complained + CASE WHEN p_status = 'complained' THEN 1 ELSE 0 END,
    updated_at = now();
END;
$function$;
ALTER FUNCTION public.update_email_provider_delivery_stats(text,text,date) SET search_path = '';


COMMIT;

-- Reload PostgREST's schema cache so the new bodies take effect without a
-- container restart (function definitions resolve at call time; this keeps
-- the RPC surface consistent with the 20261215090000 precedent).
NOTIFY pgrst, 'reload schema';
