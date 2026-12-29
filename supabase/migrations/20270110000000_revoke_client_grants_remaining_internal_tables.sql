-- Revoke client-role table privileges on remaining service-only internal tables.
--
-- All 14 tables below have RLS enabled with zero policies, so PostgREST already
-- default-denies anon and authenticated. Their table grants (SELECT, INSERT,
-- UPDATE, DELETE) were left in place, leaving fallback privileges if RLS is ever
-- disabled or a policy is added by mistake (and matching the exact debt class
-- tracked in supabase/functions/__tests__/rls-audit.test.ts).
--
-- This follows the same pattern as
-- 20261118000001_revoke_client_grants_internal_tables.sql (which closed
-- rate_limits and telegram_user_states). service_role is untouched (BYPASSRLS,
-- keeps its grants). REVOKE is idempotent and changes no runtime behavior while
-- RLS has zero policies.

REVOKE ALL ON TABLE public.api_analytics FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.email_bounce_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.email_provider_monthly_quota FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.email_suppression_list FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.grok_usage_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.group_message_deletions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.infoplist_translation_cache FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.listing_enrich_queue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.orphaned_storage_cleanup FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.rate_limit_entries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.telegram_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.translation_usage_analytics FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_user_states FROM PUBLIC, anon, authenticated;
