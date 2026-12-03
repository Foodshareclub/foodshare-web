-- partner_network_admins was created after the client-privilege containment
-- migration, so it inherited the platform's default grants: anon and
-- authenticated could TRUNCATE, REFERENCES, TRIGGER and MAINTAIN every row.
-- The table needs one thing from a client role — its owner can read the mapping
-- through RLS — so leave that and drop the rest.

REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.partner_network_admins
  FROM anon, authenticated;
