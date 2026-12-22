-- Reconcile committed containment drift on the client-role ACL layer.
--
-- Card t_e3e02691 (parent t_42b32483). The ledger rows for these versions are
-- record-only in prod (statements/name empty) and deploy.sh skips recorded
-- versions, so the committed effects below were never (re-)applied after an
-- out-of-band ACL reset: as of 2026-12-21 the public anon key read
-- posts.post_address over PostgREST (HTTP 200), phase0's TRUNCATE/REFERENCES/
-- TRIGGER/MAINTAIN revokes were absent across public, and rate_limits /
-- telegram_user_states still carried anon=arwdDxtm.
--
-- This migration replays the committed effects verbatim so future deploys and
-- fresh restores converge on the same state:
--   * 20261127230000_phase0_client_privilege_containment — the four
--     destructive/structural privilege revokes across public;
--   * 20261106000000_f1_posts_anon_column_grants + 20261128030000_live_location_
--     grant_repair (table part) — posts table-level SELECT revoked, column-level
--     SELECT projection restored (REVOKE-then-GRANT in ONE transaction:
--     posts_with_location is security_invoker and a table-level REVOKE without
--     the column GRANT breaks the public feed);
--   * 20261217120000_posts_foodsafety_column_grants — the six food-safety
--     columns, same projection;
--   * 20261118000001_revoke_client_grants_internal_tables — rate_limits and
--     telegram_user_states carry no client-role grants;
--   * 20261128030000 — analytics_full_listings client SELECT revoked,
--     service_role kept; posts_with_location SELECT granted.
--
-- The drift probe (scripts/check-acl-drift.ts) additionally found the same
-- class on profiles (anon had the committed-revoked full shape), appeals and
-- partner_donation_cards (pre-narrowing ALL shape) and webhook_delivery_log
-- (committed revoke absent); those committed projections are restored below.
-- The runtime user_events monthly-partition family is deliberately untouched
-- (runtime-managed; committed shape validated by the probe).
--
-- The 56-column projection is the catalog's posts column set minus the
-- exact-location trio (post_address, location, location_json) — the committed
-- migrations' own exclusion list. Generated, never hand-typed. Every statement
-- is idempotent: on a fresh corpus apply the originals already produced this
-- state and this file is a no-op replay.
--
-- Reversal is a GRANT; no data is rewritten and no object is dropped.
BEGIN;

-- phase0 (20261127230000): client roles cannot destroy or reshape schema.
REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

-- Client surfaces the committed corpus narrowed to a projection but live left
-- in the pre-containment ALL shape (found by the drift probe; the grants below
-- are exactly the committed ones in supabase/oracle/catalog.json — no new
-- privileges). job_worker/postgres/service_role grants are untouched.
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.profiles TO authenticated;

REVOKE ALL ON TABLE public.appeals FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.appeals TO anon, authenticated;

REVOKE ALL ON TABLE public.partner_donation_cards FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.partner_donation_cards TO anon, authenticated;

REVOKE ALL ON TABLE public.webhook_delivery_log FROM PUBLIC, anon, authenticated;

-- posts containment (20261106000000 + 20261128030000 + 20261217120000):
-- table-level SELECT gone, the committed column projection restored.
REVOKE SELECT ON public.posts FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  admin_notes,
  allergens,
  available_hours,
  category_id,
  condition,
  contact_preferences,
  created_at,
  deleted_at,
  donation,
  donation_rules,
  embedding,
  expires_at,
  food_in_fridge,
  fridge_id,
  has_pantry,
  id,
  images,
  ingredients_uncertain,
  is_active,
  is_arranged,
  label,
  linktree,
  local_map,
  location_type,
  may_contain,
  metadata,
  network,
  network_key,
  news_articles,
  opening_hours,
  partner_status,
  pickup_time,
  post_arranged_at,
  post_arranged_to,
  post_description,
  post_like_counter,
  post_name,
  post_slug,
  post_stripped_address,
  post_type,
  post_viewed_at,
  post_views,
  prefill_form,
  prepared_at,
  profile_id,
  quantity,
  storage_instructions,
  sync_version,
  synced_to_motherduck,
  tags,
  timezone,
  transportation,
  updated_at,
  use_by,
  version,
  website
) ON public.posts TO anon, authenticated;

-- analytics_full_listings table part (20261128030000).
REVOKE SELECT ON public.analytics_full_listings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.analytics_full_listings TO service_role;

-- public browse view (20261128030000).
GRANT SELECT ON public.posts_with_location TO anon, authenticated, service_role;

-- internal tables (20261118000001).
REVOKE ALL ON TABLE public.rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.telegram_user_states FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "System can manage rate limits" ON public.rate_limits;
DROP POLICY IF EXISTS "System can manage telegram states" ON public.telegram_user_states;

COMMIT;

NOTIFY pgrst, 'reload schema';
