# First administrator

A new installation has no users and no role assignments. The first administrator is created explicitly by the operator who provisions the project, once.

## Procedure

1. **Create the identity with Supabase Auth.** In a hosted project, use Dashboard → Authentication → Add user → Create new user, with auto-confirm and a random password that nobody keeps. Do not send an invitation from the dashboard: its link does not reach Access's `/auth/callback` (`tests/integration/invite.test.ts`). Locally:

   ```sh
   bash scripts/db/access-db.sh auth-user --email owner@customer.example
   # prints user_id=… and a generated password (shown once)
   ```

   The account is an ordinary Auth user. It has **no role** and no permissions.

2. **Promote it, naming both the e-mail address and the user id:**

   ```sh
   npm run db:first-admin -- --email owner@customer.example --user-id <uuid>
   ```

   In a hosted project, with the customer's installation file:

   ```sh
   npm run db:hosted -- first-admin --config customer.json --confirm <ref> --user-id <uuid>
   ```

   Both print one JSON object with `status`: `created`, or `unchanged` when this same person already came through the bootstrap and is still super administrator. After a lost connection or a stopped setup, run the command again.

3. In a hosted project the person chooses a password through "forgot password" on Access. Then they sign in and assign further roles in the app.

An account never gets a role by itself: not when it is created, confirmed, invited from the dashboard or signed up.

## What the runner adds

`first-admin` (`bootstrap_admin` in `scripts/db/lib/install.sh`) runs in one transaction under the function's own locks:

- The address must be **confirmed** in Auth. The SQL function alone does not check this, so prefer the runner to the SQL editor.
- The same person again is `unchanged`, without a new role or audit row. It needs all of: matching id and address, the `super_admin` role now, and the `first_administrator` audit row.
- `access-hosted.sh` also requires the address to be the file's `first_admin_email`, if stated, and the database to be set up for the file's `access_url`.

## What the SQL function guarantees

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
| `tests/onboarding-setup.sh` | Docker, the runners' own code | wrong id, wrong e-mail, deleted, unconfirmed and unknown users, an interruption after the account was created, repeats, an existing administrator, a lower role, four attempts at once for one and for two people |
| `npm run test:integration` (setup of b), `tests/integration/hosted.test.ts` | real Auth, `access-hosted.sh` | refused attempts before the real one, two runs at once, repeat, another person, an unconfirmed person |
| `tests/integration/invite.test.ts` | real Auth and mail | the dashboard's invitation link, and the path through "forgot password" |
| `tests/integration/access.test.ts` | real Auth + PostgREST | bootstrap through the runner, the API cannot reach it (anon, roleless and admin sessions), a second bootstrap is refused, exactly one assignment, audit row |
