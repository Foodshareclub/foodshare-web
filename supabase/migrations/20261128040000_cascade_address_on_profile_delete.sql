-- Account deletion is blocked for every user whose signup created an address.
--
-- public.address.profile_id references public.profiles(id) with no ON DELETE
-- action, while profiles.id references auth.users(id) ON DELETE CASCADE. The
-- delete therefore cascades from auth.users to profiles and is then stopped by
-- the address row that signup creates for the same user. DELETE
-- /functions/v1/api-v1-profile?action=account returns "Failed to delete
-- account" and the auth user survives.
--
-- An address belongs to its profile and must not outlive it. Match
-- user_addresses, which already cascades, so account deletion works.
BEGIN;

ALTER TABLE public.address DROP CONSTRAINT IF EXISTS fk_address_profiles;
ALTER TABLE public.address
  ADD CONSTRAINT fk_address_profiles
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

COMMIT;
