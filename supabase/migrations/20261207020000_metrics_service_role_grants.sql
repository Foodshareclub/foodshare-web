-- The metrics tables are written by the service-role client used by the health
-- and alert functions, and read by ops-v1 /status through the same client.
-- Creating the schema/tables was not enough: service_role had no USAGE on the
-- schema and no table/sequence privileges, so every write was caught by the
-- existing try/catch and every read silently fell back to an empty result.
--
-- RLS stays enabled with no policies. service_role bypasses RLS, while anon and
-- authenticated receive neither this schema usage nor these table privileges.

GRANT USAGE ON SCHEMA metrics TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA metrics TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA metrics TO service_role;

-- Future metrics tables/sequences created by the migration owner should follow
-- the same rule rather than repeating this outage.
ALTER DEFAULT PRIVILEGES IN SCHEMA metrics
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA metrics
  GRANT USAGE, SELECT ON SEQUENCES TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE EXCEPTION 'service_role does not exist; metrics grants were not applied';
  END IF;
  IF NOT has_schema_privilege('service_role', 'metrics', 'USAGE') THEN
    RAISE EXCEPTION 'service_role cannot use the metrics schema';
  END IF;
END $$;