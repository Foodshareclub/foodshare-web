-- Disable the unused graphql_public surface (attack-surface reduction, t_d78556a2).
--
-- The estate exposed pg_graphql (schema graphql) + the graphql_public wrapper +
-- the Kong /graphql/v1 route with zero application/CI/cron/client consumers
-- (2026-12-25 inventory, t_4842dcf6). The key-auth gate was not a real barrier:
-- the anon key ships public in the web/app clients.
--
-- Change set: drop the extension + schema here; remove the Kong route
-- (volumes/api/kong.yml); remove the smoke-gate call
-- (scripts/sql/smoke-schema-grants.sql) in the same pass, or every deploy
-- after the drop fails at smoke (deploy.sh rolls back on undefined_function).
-- Reversible: the supabase stack's extension baseline recreates pg_graphql on
-- rebuild, and 20261125050000_restore_supabase_schema_grants.sql re-grants it
-- (its graphql blocks are to_regnamespace/to_regprocedure-guarded, so they are
-- a no-op while the surface is gone and replay-safe on a fresh corpus apply).
-- Idempotent: IF EXISTS throughout — a no-op on databases without the
-- extension (e.g. a fresh oracle replay before the stack baseline runs).

DROP EXTENSION IF EXISTS pg_graphql CASCADE;
DROP SCHEMA IF EXISTS graphql_public CASCADE;
