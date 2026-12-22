ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_volunteer boolean;

COMMENT ON COLUMN public.profiles.is_volunteer IS
  'Self-reported profile preference. Verified volunteer roles are managed separately.';
