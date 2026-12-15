-- t_f96d93bf: listing_image_hashes was created after 20261127230000 revoked
-- TRUNCATE/REFERENCES/TRIGGER/MAINTAIN from client roles on existing tables.
-- PostgreSQL default privileges grant ALL on a new public table to anon and
-- authenticated, so the new table re-introduced the destructive grants the
-- phase-0 containment removed and tripped test-posts-column-privileges.ts.
--
-- Keep only what the table's design needs: authenticated may INSERT under the
-- existing insert-own RLS policy; anon holds nothing; service_role keeps its
-- default grants for the edge function capture path. RLS stays enabled.
BEGIN;

REVOKE ALL ON TABLE public.listing_image_hashes FROM PUBLIC, anon, authenticated;
GRANT INSERT ON TABLE public.listing_image_hashes TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
