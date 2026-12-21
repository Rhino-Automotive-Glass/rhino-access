-- The provisioning ledger shared by every database module of one
-- installation: which module file was applied, with its sha256. This is the
-- only definition of it. supabase/module.json publishes it as the
-- provisioningLedger contract, version 1; the rules for consumers are in
-- docs/platform/phase-1c-handoff.md.
--
-- A fragment: the caller runs it inside its own transaction, as the database
-- owner, before the first module file. Safe to repeat: it never changes or
-- removes a record. It is not a migration and is never recorded in the ledger.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS private.platform_migrations (
  module text NOT NULL,
  version text NOT NULL,
  name text NOT NULL,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module, version)
);
COMMENT ON TABLE private.platform_migrations IS
  'Provisioning ledger: which module files were applied, with their sha256. Written only by the provisioner.';
REVOKE ALL ON private.platform_migrations FROM PUBLIC, anon, authenticated, service_role;
