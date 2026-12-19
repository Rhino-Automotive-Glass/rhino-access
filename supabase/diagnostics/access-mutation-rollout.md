# Access mutation rollout

Ship [the hardening migration](../migrations/20261219200122_harden_access_mutations.sql) and the matching Rhino Access build in one maintenance window. The migration changes a shared database used by multiple apps.

## Before rollout

1. Verify the target matches migrations 013 and 014, including the private hierarchy helper, the three-argument override function, UUID audit IDs and the existing role and permission triggers. Confirm the migration owner can add a trigger on `auth.users`.
2. Check sibling deployments and external tools for direct writes to `user_permissions`, direct role deletion, direct audit inserts or calls to `log_audit_event`. Move any remaining writers to checked functions or server-side events before applying the migration. The new override function requires a revision and a clear flag.
3. Run `npm test`, `npm run test:db`, `npm run lint` and `npm run build`. The database suite runs in an isolated Docker container with synthetic accounts, legacy tables and sibling policies. Stage the release against the shared schema, including an actual Auth soft deletion of a disposable test account.

## Deployment

Pause admin changes and drain older Access instances. Apply only the new SQL migration once, then activate the matching build and reload any open editors. Existing authenticated clients lose direct writes to audit logs and overrides. The old build cannot save overrides or write invite and password events after migration. The new build requires the new RPCs for directory reads and mutations.

Verify a lower-level account can be updated, a peer is refused, and two editors saving the same snapshot produce one conflict when their changes differ. A failed override read must leave editing disabled. Check the audit viewer labels prior rows as unverified and shows the correct actor for new changes.

## Recovery

- **Removal pending** means RBAC was revoked. Auth deactivation may still be outstanding. Use **Retry removal** in Users. The completion trigger records the soft deletion and removes the pending marker in the Auth transaction. Do not manually clear pending markers or restore assignments while deactivation is unresolved.
- Invites and password changes occur in Supabase Auth before their separate audit write. If audit recording fails, reconcile the server logs with Auth history. Repeating the operation can resend an email or replace a password.
- If the migration fails, its transaction rolls back. After a successful migration, keep the tightened permissions and deploy a compatible fix. Replaying older SQL can restore obsolete write access.
