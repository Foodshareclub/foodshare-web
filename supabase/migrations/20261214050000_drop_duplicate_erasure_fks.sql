-- Remove duplicate user-identity FKs left by the erasure cascade.
--
-- 20261214040000 re-added post_reports_reporter_id_fkey on reports.profile_id,
-- but reports has no reporter_id column; reports_profile_id_fkey already
-- enforces the same column with ON DELETE CASCADE. It also added
-- posts_profile_id_profiles_fkey beside the canonical posts_profile_id_fkey.
-- Both duplicates are redundant; keep the canonical CASCADE constraints.
ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS post_reports_reporter_id_fkey;
ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_profile_id_profiles_fkey;
