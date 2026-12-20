# First administrator

A new installation has no users and no role assignments. The first administrator is created explicitly by the operator who provisions the project, once.

## Procedure

1. **Create the identity with Supabase Auth.** In a hosted project, use Dashboard → Authentication → Add user (or Invite). Locally:

   ```sh
   bash scripts/db/access-db.sh auth-user --email owner@customer.example
   # prints user_id=… and a generated password (shown once)
   ```

   The account is an ordinary Auth user. It has **no role** and no permissions.

2. **Promote it, naming both the e-mail address and the user id:**

   ```sh
   npm run db:first-admin -- --email owner@customer.example --user-id <uuid>
   ```

   In a hosted project, run the same function as the database owner (SQL editor), not through the API:

   ```sql
   SELECT private.access_bootstrap_first_administrator('owner@customer.example', '<uuid>');
   ```

3. Sign in to Access and assign further roles in the app.

## What the procedure guarantees

`private.access_bootstrap_first_administrator(p_email, p_user_id)`:

- Runs only as the database owner. `anon`, `authenticated` and `service_role` cannot execute it or see `private`, and it refuses on its own when a signed-in user's claims are present (`auth.uid()` not null), even for the owner.
- Requires both arguments, and an **active** (`deleted_at IS NULL`) Auth user whose id **and** e-mail match (case and surrounding spaces ignored). A typo in either is refused (`P0002`) without changes.
- Takes an advisory lock and locks `user_roles`, then refuses if **any** user already has a role at level 80 or above. It is a bootstrap, not a backdoor: once an administrator exists it can never be used again, for anyone, including the same person.
- Assigns exactly `super_admin` to that user (`assigned_by` NULL: nobody assigned it through the app), then verifies that exactly one administrator assignment exists.
- Writes two audit rows: the trigger's `user_role` / `create` row, and a `first_administrator` row with `user_email = 'system:first-administrator'` and the database user who ran it.
- Returns `{user_id, email, role}`.

Nothing is hard-coded: no e-mail address, password or user id lives in the repository. Provisioning never creates users. Test accounts exist only in test fixtures (`tests/first-admin.sql`, `tests/integration`, `db:seed:test`) and use `@example.test` addresses.

## Tests

| Test | Kind | Covers |
|---|---|---|
| `tests/first-admin.sql` | Docker, restricted and legacy grants | mismatched id/e-mail, deleted user, unknown user, missing argument, call by `authenticated` and `service_role`, owner with signed-in claims, self-promotion through `user_roles` (to `super_admin` and to `viewer`), exactly one assignment, audit rows, refusal after success (other user and same user), normal admin path afterwards |
| `tests/integration/access.test.ts` | real Auth + PostgREST | bootstrap through the runner, the API cannot reach it (anon, roleless and admin sessions), a second bootstrap is refused, exactly one assignment, audit row |
