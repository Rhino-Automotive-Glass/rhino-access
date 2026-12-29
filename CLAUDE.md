# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Rhino Access is the centralized User & Permission Management hub for the Rhino app ecosystem. It manages users, roles, and fine-grained permissions across the Rhino apps sharing a single Supabase project:

- **Rhino Access** (this app) — admin hub at app.rhinoautoglass.mx (Vercel project `rhino-access`; merging to `main` deploys it)
- **Rhino Origin** — origin sheets/formats at origin.app.rhinoautoglass.mx
- **Rhino Code** — product codes/descriptions at code.app.rhinoautoglass.mx
- **Rhino Stock** — inventory at stock.app.rhinoautoglass.mx
- Also Rhino Plan (plan.app.rhinoautoglass.mx) and Rhino Catalog (catalog.app.rhinoautoglass.mx). The old `*.vercel.app` addresses were the production domains until 2026-12-10

**Never remove the `*.vercel.app` domains from the Vercel projects.** Each project keeps its old `<project>.vercel.app` name (`rhino-access.vercel.app`, `rhino-product-code-description.vercel.app`, …) as a second Production domain beside its `*.app.rhinoautoglass.mx` address:
- Each app's `next.config.ts` redirects pages on the old host to the same path on the new one (307, `/api/*` excluded). Old bookmarks and emailed links depend on it.
- A released `*.vercel.app` name can be claimed by another Vercel account. While Supabase's Redirect URLs still list it, that account could receive genuine password-reset links, token included, for our users.
- Don't use **Edit** on the old entry: renaming it to the new address took every old address down on 2026-12-10. Add new domains with **Add Domain**.
- Don't set a Vercel domain redirect on it either. That would also redirect `/api/*`, and a CORS preflight cannot follow a redirect.
- If a project is renamed, recreated or moved to another team, re-add its old `*.vercel.app` name straight away.

**Preview deployments** (one per pull request) sit behind Vercel Authentication and use the same Supabase variables as Production, so an invite, role change or password set in a preview is real. Open them in a browser signed in to Vercel. Don't fetch them with `vercel curl`: it silently adds a Protection Bypass for Automation secret to the project, which stays until someone revokes it (happened on 2026-12-21, revoked straight away).

## Commands

- `npm run dev` — Start development server (port 3000)
- `npm run build` — Production build
- `npm start` — Start production server
- `npm run lint` — Run ESLint
- `npm test` — Route unit tests (`tests/*.test.ts`, `node:test` through `tsx`, Supabase mocked)
- `npm run test:db` — Database suite (`tests/database.sh` → `tests/database-suite.sh`), run in a throwaway, network-isolated Docker Postgres. It replays the history through `supabase/bootstrap/replay.sh` (restricted and legacy default grants), installs the clean baseline (`tests/baseline.sql`, `security.sql`, `first-admin.sql`, `registration.sql`, `access.sql`, also under legacy grants), checks rebuild determinism, compares history with the baseline (`tests/schema-snapshot.sql`, reviewed differences in `tests/schema-equivalence.allow`) and checks the registry against production's (`tests/fixtures/rhino-registry.expected.tsv`). Then `tests/provisioning-ledger.sh` runs the real installer (`scripts/db/lib/install.sh`) against its own throwaway Postgres: ledger creation, repeat runs, rollback, refusals. `tests/onboarding-setup.sh` does the same for the first administrator, concurrent installers, a Platform-managed database and Stock added later (shared harness: `tests/lib/installer-db.sh`). Needs Docker; never touches the shared project. `tests/legacy.sql` is only a stand-in for Auth: never load it into Supabase
- `npm run test:integration` — Rebuilds the disposable local Supabase stacks `rhino-access-local-a`/`-b` and runs `tests/integration/*.test.ts` against real Auth + PostgREST + Mailpit (bootstrap, authorization, launcher, isolation, deployment identity: a = Access only as customer `local-a`, b = Access + Stock as `local-b`)
- `npm run test:app -- --target access-local:<a|b>|platform:<owner.json> --customer <id> --origin http://localhost:<port> [--stock-url …] [--brand <file>] [--check|--serve|--smoke]` — `scripts/test/local-app.mjs`: owner-checks an already provisioned disposable project, builds one installation in a temporary copy (no `.env` file), serves it on loopback and optionally runs the browser smoke suite (`tests/browser/`, system Chrome). Docs: `docs/platform/access-deployment.md`
- `npm run db:start | db:provision | db:status | db:verify | db:register | db:seed:test | db:first-admin | db:rebuild | db:stop`, `npm run test:security` — `scripts/db/access-db.sh`, disposable local stacks only (environments `a`/`b`, ports 573xx/574xx, add `-- --env b`). It takes no database URL. Docs: `docs/platform/standalone-provisioning.md`
- `npm run db:hosted -- <command> --config <installation.json>` — `scripts/db/access-hosted.sh`: installs, upgrades and configures Access (database **and** Auth settings, via the Management API) in a hosted **customer** project. Refuses the shared Rhino project and the linked project (`scripts/db/protected-projects`); writes need `--confirm <ref>`. Secrets only from env (`ACCESS_DB_URL`, `SUPABASE_ACCESS_TOKEN`, `ACCESS_SMTP_PASSWORD`). Runbook: `docs/platform/customer-installation.md`. Shares `scripts/db/lib/install.sh` with `access-db.sh`. Email templates: `supabase/auth-templates/` (customer projects and local stacks only; the shared project's templates stay hand-managed)
- `node scripts/db/onboarding.mjs check|convert --deployment <v1.json> [--operator <inputs.json>] [--previous <v1.json>]` — offline: checks a Platform deployment file for Access and converts it into the `access-hosted.sh` installation file (JSON report, exit 0 ready / 3 incomplete / 2 refused). Contract, mapping, owners and recovery: `docs/platform/phase-4b-handoff.md`; fixtures: `tests/fixtures/onboarding/`. A database with a `brilliant` schema belongs to Platform: Access's `provision`/`register` refuse it
- Running `next dev` appends a Next.js agent-rules block to `AGENTS.md`; do not commit it unintentionally

## Environment Variables

`NPM_TOKEN` — GitHub token with `read:packages`, needed by `.npmrc` to install `@rhino-automotive-glass/auth-ui` from GitHub Packages. Required locally for `npm install` (e.g. `NPM_TOKEN=$(gh auth token) npm install`) and as a Vercel environment variable for builds.

Copy `.env.local.example` to `.env.local`. Required values from Supabase dashboard:
- `NEXT_PUBLIC_SUPABASE_URL` — Supabase project URL
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase publishable anon key
- `SUPABASE_SERVICE_ROLE_KEY` — Service role key (server-only, bypasses RLS)
- **Installation identity** (Phase 2A, `app/lib/installation.ts`, validated in `next.config.ts`; a missing or conflicting value fails the build): `NEXT_PUBLIC_CUSTOMER_ID` is required. **Rhino's Vercel project must set `NEXT_PUBLIC_CUSTOMER_ID=rhino` and `NEXT_PUBLIC_AUTH_COOKIE_MODE=rhino-legacy`** (0.9.x cookie behavior, Rhino's trusted app mapping); customers set `NEXT_PUBLIC_SITE_URL` = `NEXT_PUBLIC_ACCESS_URL` (+ `NEXT_PUBLIC_STOCK_URL` with Stock) and get host-only cookies named per customer and site. Needs auth-ui 0.10.2. Rules, Rhino rollout, examples (`tests/fixtures/deployments/`): `docs/platform/access-deployment.md`. Never infer the installation from the request host or from branding.
- `NEXT_PUBLIC_SITE_URL` — In customer deployments, required and equal to `NEXT_PUBLIC_ACCESS_URL`. In Rhino's legacy mode, optional base URL of this app, read by `getSiteUrl()`. Admin invites use it unless `INVITE_APP_URL` is set. Unset on Vercel: `app/lib/auth/siteUrl.ts` then uses `VERCEL_PROJECT_PRODUCTION_URL` (the production domain, set on every deployment), so invites from previews also link to production, whose `/auth/callback` is the allowlisted one. Without either it falls back to `VERCEL_URL` and then `http://localhost:3000`. When invites were built from `localhost` in production they were unusable for the recipient.
- `INVITE_APP_URL` — Optional origin of the app where admin invites land (its `/auth/callback`). **Rhino's Vercel project sets `https://code.app.rhinoautoglass.mx`**; unset, invites land in this app (every customer installation). It must be exactly the origin of an enabled app of this installation (`app/lib/auth/inviteTarget.ts`: a customer's Stock; Rhino's mapped apps); anything else fails the build and makes the invite route refuse before sending (500).
- Branding, read at build time by `app/lib/branding.ts` (also validated in `next.config.ts`; a bad value fails the build): `NEXT_PUBLIC_BRAND_PROFILE` (`rhino`: **set in Rhino's Vercel project**), `NEXT_PUBLIC_BRAND_NAME`, `NEXT_PUBLIC_BRAND_ORGANIZATION`, `NEXT_PUBLIC_BRAND_LOGO`, `NEXT_PUBLIC_BRAND_AUTH_BACKGROUND` (path under `/public` or https URL). Unset: neutral "Access", no logo, `public/branding/auth-background.svg`. Never hardcode "Rhino" in UI copy; use `branding`.

## Architecture

### Tech Stack
- **Framework**: Next.js 16 with App Router, React 19, TypeScript
- **Backend/Auth/DB**: Supabase (PostgreSQL + Auth + PostgREST)
- **Styling**: Tailwind CSS v4 with custom utility classes in `app/globals.css`
- **Validation**: Zod schemas in `app/lib/validations/schemas.ts`

### Supabase Clients (`app/lib/supabase/`)
Three Supabase client variants used depending on context:
- `client.ts` — Browser-side client (uses public anon key, respects RLS)
- `server.ts` — Server-side client (manages cookies for session persistence)
- Both cookie-based clients pass `cookieOptions: getAuthCookieOptions(host)` from auth-ui (browser: `window.location.hostname`; server: the `host` header). On `*.app.rhinoautoglass.mx` that scopes the session cookie to the zone, so one sign-in covers every Rhino app; everywhere else (`*.vercel.app`, previews, localhost) it is `{}` and the cookie stays host-only. Every Rhino app's clients must do the same, or sign-in and sign-out stop agreeing between apps. Design: `docs/superpowers/specs/2026-12-10-shared-session-design.md`
- `admin.ts` — Admin client (uses service role key, bypasses RLS; server-only for `auth.admin.*` calls)

### Authentication (`app/lib/auth/`)
- **Auth comes from `@rhino-automotive-glass/auth-ui`** (0.10.2+), the shared package used by every Rhino app (source: `../rhino-auth-ui`; integration standard in its `skills/rhino-auth-ui/SKILL.md`). Do not copy its logic back into this app.
  - Screens: `app/(auth)/layout.tsx` renders `AuthLayout` once (title "Rhino Access", subtitle "Gestión de usuarios y permisos") for `/login`, `/signup`, `/forgot-password` and `/reset-password`; each page renders only the package's screen (`LoginScreen`, `SignupScreen`, `ForgotPasswordScreen`, `ResetPasswordScreen`) with the browser Supabase client. All login text, Supabase errors included, is Spanish and comes from the package (since 0.9.0, 2026-12-11): add no headings, links or notices around a screen. `/account/password` (dashboard group) renders `ChangePasswordForm`, which checks the current password with a sign-in before changing it.
  - `app/globals.css` must keep `@import "@rhino-automotive-glass/auth-ui/styles.css";` right after Tailwind, or the forms render unstyled.
  - Server entry `@rhino-automotive-glass/auth-ui/server`: `app/auth/callback/route.ts` is `createAuthCallbackHandler({ createClient })`, and `proxy.ts` is `createAuthProxy`.
- `actions.ts` — Server action (`'use server'`) for `signOut`
- `constants.ts` — `SIGNUP_ENABLED` and the `MIN_PASSWORD_LENGTH` re-export for client pages.
- `passwordLimits.ts` — `MIN_PASSWORD_LENGTH` (**6**, the same as auth-ui's default since 0.7.4) and `MAX_PASSWORD_LENGTH` (72). Import-free, so server code (e.g. `schemas.ts`) imports it directly. It is passed as `minLength` to every auth-ui password form. Supabase separately enforces the project's **Minimum password length** (Auth settings, shared by every Rhino app, currently 6). Every Rhino app uses 6; a change goes into auth-ui's `MIN_PASSWORD_LENGTH` first, then here.
- `siteUrl.ts` — `getSiteUrl()`, this app's base URL; `getInviteAppUrl()` / `getInviteRedirectUrl()`, where admin invites land (`INVITE_APP_URL`, else this app)
- **Public signup is closed** (2026-12-10): `SIGNUP_ENABLED = false` in `app/lib/auth/constants.ts` here and in every other Rhino app, and the shared project's Supabase setting **Allow new users to sign up** is off, so the Auth API refuses sign-ups too. `/signup` 404s and the login page shows the invitation notice. Admin invites via `POST /api/admin/users/invite` still work. Accounts that self-signed-up while it was open have **no role and no permissions** (production removed `on_auth_user_created` in migration 018) until an admin assigns one on `/users/[id]`. Reopening needs both the constant in every app and that Supabase setting.
- **Email links all land on `/auth/callback`.** It verifies `token_hash` links and PKCE `code` links, sends `type=recovery` and `type=invite` to `/reset-password` and everything else to `/`, and sends failures to `/login?error=<code>`. The login page renders `<AuthCallbackError />`, which shows a fixed message per code, never the raw query value.
  - `SignupScreen` and `ForgotPasswordScreen` get no `redirectTo`: the package default `${origin}/auth/callback` is the callback. Never pass `resetPath`.
  - The admin invite passes `redirectTo: getInviteRedirectUrl()`. In Rhino (`INVITE_APP_URL` set) that is **Rhino Code's** callback (`https://code.app.rhinoautoglass.mx/auth/callback`, on the allowlist). Rhino Code runs the same auth-ui handler, so the invitee chooses a password on Rhino Code's `/reset-password` and starts in Rhino Code, signed in there (with the shared cookie, that session also signs them in to Rhino Access and the other apps). Elsewhere it is this app's own callback. Only invites do this; signup and forgot-password always return here.
- **Proxy (`proxy.ts`):** guest-only pages send signed-in users to `/`; `/auth/*` and `/reset-password` are open; every other page sends signed-out users to `/login`. `/api/*` is not redirected: API routes check the session themselves and answer 401/403 JSON.
- **The shared Supabase email templates build links from `{{ .RedirectTo }}`:**
  ```html
  <a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&amp;type=invite">Accept the invite</a>
  ```
  Two things this gets right, both learned the hard way:
  - **Not `{{ .ConfirmationURL }}`** — that returns the session in the URL **fragment** (`#access_token=…`). Fragments are never sent to the server, so a route handler structurally cannot read them.
  - **Not `{{ .SiteURL }}`** — several apps share this Supabase project, but there is only **one** project-wide Site URL and **one** set of email templates. Site URL is `https://app.rhinoautoglass.mx` (Rhino Access) since 2026-12-10. Before that it pointed at Rhino Code, so a `{{ .SiteURL }}`-based link sent Rhino Access invitees to that app. `{{ .RedirectTo }}` resolves to the `redirectTo` the *calling* app passed, so one shared template serves every app.
- Because the template appends `?token_hash=…`, the `redirectTo` passed from code must carry **no query string of its own** — otherwise the link gets two `?`.
- Any `redirectTo` / `emailRedirectTo` URL must appear in the project's Auth **Redirect URLs** allowlist (`https://app.rhinoautoglass.mx/auth/callback` must be listed). An unlisted value is silently dropped in favour of Site URL — which lands you back on the wrong app with no error explaining why.
- `redirect()` throws `NEXT_REDIRECT` internally — do NOT wrap server action calls in try/catch or it will flash an error before the redirect completes

### Supabase TypeScript Gotcha
When using `.select('roles(hierarchy_level)')` (joined/embedded selects), Supabase returns the joined field typed as an array. To cast to a single object, use `as unknown as { hierarchy_level: number } | null` — a direct `as` cast causes TS errors because the types don't overlap.

---

## RBAC System — How Roles & Permissions Work

### Overview

The RBAC system has three layers:
1. **Roles** — every user has exactly one role (stored in `user_roles`)
2. **Role permissions** — each role has a default set of permissions (stored in `role_permissions`)
3. **User overrides** — individual users can be granted or denied specific permissions beyond their role (stored in `user_permissions`)

When resolving a user's effective permissions: `(role_permissions UNION user_grants) MINUS user_denies`. Deny always wins.

### Roles & Hierarchy

Roles are database-driven (not hardcoded). Defined in the `roles` table with a `hierarchy_level`:

| Role | Level | Description |
|------|-------|-------------|
| `super_admin` | 100 | Full system access. Can manage roles, permissions, and all users. |
| `admin` | 80 | Can manage users and most settings. Cannot manage role/permission definitions. |
| `editor` | 60 | Can create and edit content across all child apps. |
| `quality_assurance` | 50 | Can review, approve/reject, and flag items. |
| `approver` | 40 | Can approve submissions and changes. |
| `viewer` | 10 | Read-only access to child apps. Default for new users. |

**Hierarchy enforcement:**
- You can only assign roles with a level **below** your own (admin at 80 cannot assign super_admin at 100)
- You can only delete users with a level **below** your own
- You cannot change your own role or delete yourself
- RLS policies enforce this at the database level via `current_user_hierarchy_level()`
- API routes check each target with `access_target_levels(user_id)` (through `requireTargetUserBelowRequester` in `app/lib/rbac/apiMiddleware.ts`). It returns `{ requesterLevel, targetLevel, pendingRemoval }`. It raises an error instead of returning when the caller is below 80, the target is missing or soft-deleted, the target is at or above the caller, or the target is the caller. A failed or hidden lookup can never read as level 0. A missing `user_roles` row is level 0
- Every `user_roles` and `user_permissions` write passes the `guard_*_assignment` triggers. They refuse a target that is soft-deleted or has a pending removal. For a signed-in role write they also require `access.manage_users` and set `assigned_by` to the caller. Direct `DELETE` on `user_roles` is revoked; removal goes through `prepare_user_removal`

### Permissions

Permissions are fine-grained, per-app actions stored in the `permissions` table with three columns:
- `app` — which app (`access`, `origin`, `code`, `stock`)
- `action` — what operation (`view`, `create`, `edit`, `delete`, `approve`, `manage_users`, etc.)
- `resource` — optional sub-resource (`origin_sheets`, `product_codes`, `inventory`)
- Unscoped permissions (`resource IS NULL`) are unique per `(app, action)` through the partial index `permissions_unscoped_key`. The three-column constraint never caught them, because `NULL`s never compare equal

Current permissions seeded by the migration:

**Rhino Access** (this app):
`manage_users`, `manage_roles`, `manage_permissions`, `view_audit_logs`

**Rhino Origin**: `view`, `create`, `edit`, `delete`, `approve` on `origin_sheets`

**Rhino Code**: `view`, `create`, `edit`, `delete` on `product_codes`

**Rhino Stock**: `view`, `create`, `delete`, `adjust_inventory` on `inventory`

### Default Role Permissions (seeded in migration)

| Role | Gets |
|------|------|
| `super_admin` | All permissions across all apps |
| `admin` | Everything except `manage_roles` and `manage_permissions` |
| `editor` | `view`, `create`, `edit` across all child apps (no access app perms) |
| `quality_assurance` | `view`, `approve` across all child apps |
| `approver` | `view`, `approve` across all child apps |
| `viewer` | `view` only across all child apps |

### User-Specific Overrides

On the `/users/[id]` page, admins can grant or deny individual permissions beyond the user's role:
- **Grant** (green) — gives a permission the role doesn't include
- **Deny** (red) — revokes a permission the role normally includes
- Overrides are stored in `user_permissions` with `granted: true/false`
- Deny always wins over both role grants and user grants
- Reads and saves go through RPCs only. Clients cannot write `user_permissions` directly, and admins can no longer read other users' overrides through RLS. Both RPCs require `access.manage_permissions` and a target below you that has no pending removal:
  - `get_user_override_snapshot(user_id)` returns the role, the role's permission IDs, the overrides and a `revision` (an md5 of the snapshot).
  - `replace_user_permission_overrides(user_id, grants, revokes, revision, clear)` saves atomically under a per-user advisory lock. A stale `revision` raises `40001`, which the API returns as 409 "Permissions changed. Reload before saving." `clear` must be true exactly when both lists are empty, so a failed or incomplete read can never wipe a user's overrides. If the read fails, `/users/[id]` keeps editing disabled.
  - The older three-argument function was moved to the `private` schema and cannot be called from outside.

### How Permission Checks Work

**Server-side (API routes):**
```typescript
// Check a specific permission
const result = await requirePermission(request, 'access', 'manage_users');
if (result instanceof NextResponse) return result; // 401 or 403

// Check minimum hierarchy level
const result = await requireMinLevel(request, 80);
if (result instanceof NextResponse) return result;
```

**Client-side (React components):**
```typescript
const { hasPermission, role } = useRole();
if (hasPermission('origin', 'edit', 'origin_sheets')) { /* show edit UI */ }
```

**Child apps (same Supabase project, no HTTP needed):**
```typescript
// Check single permission
const { data: canEdit } = await supabase.rpc('user_has_permission', {
  p_app: 'origin', p_action: 'edit', p_resource: 'origin_sheets'
});

// Get all permissions at once
const { data: perms } = await supabase.rpc('get_user_permissions', {
  p_user_id: user.id
});
```

### New User Flow

1. Admin invites user via `/users` page → calls `POST /api/admin/users/invite`
2. Supabase sends invite email via `adminClient.auth.admin.inviteUserByEmail()`, linking to the `/auth/callback` of `INVITE_APP_URL` (Rhino: Rhino Code) or of this app. The invitee chooses a password there and starts in that app
3. User's role is assigned immediately in `user_roles`
4. Accounts created directly in the shared project remain without a role until an admin assigns one; production removed `on_auth_user_created` in migration 018
5. Signup is closed (`SIGNUP_ENABLED = false`, Supabase sign-ups off). When it was on, users could self-register at `/signup`. They confirm via the email link (→ `/auth/callback`), land on the dashboard with no permissions, and wait for an admin to assign a role

### User Deletion

- `DELETE /api/admin/users/[userId]` soft-deletes a user (`deleteUser(id, true)`) — sign-in is revoked and `deleted_at` is set, but the `auth.users` row and audit history survive
- Two phases, because the Auth call cannot join a database transaction:
  1. `prepare_user_removal(user_id)` runs as the admin, in one transaction. It records a marker in `private.pending_user_removals`, deletes the user's `user_permissions` and `user_roles` and writes a `user_removal_pending` audit row. A soft delete leaves the `auth.users` row in place, so the `ON DELETE CASCADE` FKs never fire; that is why the rows are deleted here. While the marker exists, the guard triggers refuse new roles and overrides for the user.
  2. `deleteUser(id, true)`, then `access_removal_complete(user_id)` (service role) confirms the outcome. The `complete_access_removal` trigger on `auth.users` fires when `deleted_at` is set. In the same Auth transaction it removes the marker and writes the `delete` audit row with the original actor.
- If the Auth call fails or its response is lost, the route answers 503. Access is already revoked, and the user is listed as **Removal pending** (`status: 'removing'`, from `pending_access_removals()`) with a **Retry removal** button. Retrying the same DELETE resumes the removal safely. Never clear a pending marker or restore a role by hand while deactivation is unresolved
- Soft-deleted users are filtered out of listings by the `deleted_at` checks in `/api/admin/users` and `/api/admin/users/[userId]`, and by `get_app_access_counts()`
- Protected by hierarchy check — cannot delete users at or above your own level
- Cannot delete yourself

### Admin Password Reset

- For users who forgot their password and can't (or won't) use `/forgot-password`. On `/users/[id]`, "Set Password" opens `components/SetPasswordModal.tsx`: the admin types a password or generates one (16 chars, no look-alikes so it can be read aloud), then tells the user directly. Nothing is emailed. The user can change it later at `/account/password`; a change is **not** forced at next sign-in (that would need the shared `auth-ui` package and all four apps).
- `PUT /api/admin/users/[userId]/password` calls `updateUserById(id, { password, email_confirm: true })`. The password works in every Rhino app, since they share the Supabase project. `email_confirm` lets an invited user who never accepted the invite sign in; without it Supabase refuses with "Email not confirmed".
- **Guarded by `requireMinLevel(80)`, not `manage_users`.** Setting a password lets the admin sign in as that user. `manage_users` can be granted to a sub-80 user through an override, and RLS hides other users' roles from them, so `requireTargetUserBelowRequester` would read every target as level 0 and pass — account takeover of anyone, admins included. Plus the hierarchy check (target strictly below you) and no self-reset.
- Length: `MIN_PASSWORD_LENGTH` (6) to `MAX_PASSWORD_LENGTH` (72, bcrypt's limit), both in `app/lib/auth/passwordLimits.ts`. Supabase's own policy errors are passed through.
- Audited best-effort via `record_access_auth_event(actor, target, 'password_set', email_was_confirmed => …)` with the service role. The actor comes from `getUser()`, never from the request body. The response carries `auditRecorded`, so a failed audit write is visible without setting the password again. The password is never logged or returned. Existing sessions of the user are not revoked; setting a password does not lift a deactivation.

---

## Database

### Tables

| Table | Purpose |
|-------|---------|
| `auth.users` | Built-in Supabase auth users |
| `roles` | Role definitions (name, display_name, hierarchy_level, is_system) |
| `permissions` | Permission definitions (app, action, resource, display_name) |
| `role_permissions` | Junction: default permissions per role |
| `user_permissions` | Per-user overrides (granted boolean for grant/deny) |
| `user_roles` | Maps user_id → role_id (one role per user, UNIQUE on user_id) |
| `audit_logs` | Tracks changes (id, user_id, user_email, action, resource_type, resource_id, old_data, new_data, ip_address, user_agent, created_at) |

### RPC Functions (usable by all apps)
- `user_has_permission(p_app, p_action, p_resource)` — returns boolean for current auth user
- `get_user_permissions(p_user_id)` — returns table of (app, action, resource) for a user
- `current_user_hierarchy_level()` — returns int for current auth user (used in RLS policies)

Rhino Access RPCs (migration `20261219200122`). The first group is callable by `authenticated` and checks permissions inside:
- `access_target_levels(user_id)` — hierarchy check for admin mutations (see Hierarchy enforcement)
- `get_user_override_snapshot(user_id)` / `replace_user_permission_overrides(user_id, grants, revokes, revision, clear)` — override reads and saves (see User-Specific Overrides)
- `prepare_user_removal(user_id)` — phase 1 of user removal
- `search_access_audit(q, limit, offset)` — `search_audit_logs` plus the `server_recorded` flag

These are service-role only:
- `pending_access_removals(user_ids[])`
- `access_removal_complete(user_id)`
- `record_access_auth_event(actor, target, event, requested_role, email_was_confirmed)` — `invite` and `password_set` events only, no free-form JSON

`log_audit_event` can no longer be executed by `authenticated` or `anon`.

### Triggers
- `on_auth_user_created` was removed in production migration 018; direct accounts have no role until assigned
- `audit_user_role_changes` on `user_roles` — INSERT/UPDATE/**DELETE** → `audit_logs` (migration 010 added DELETE; without it, revoking access was unrecorded)
- `audit_user_permission_changes` on `user_permissions` — INSERT/UPDATE/DELETE → `audit_logs`. `resource_id` is the *subject* user, so filtering the audit log by a user id returns their role and override history together
- `set_roles_updated_at` / `set_user_roles_updated_at` — auto-updates `updated_at`
- `guard_role_assignment` on `user_roles` / `guard_override_assignment` on `user_permissions` (BEFORE INSERT/UPDATE) — see Hierarchy enforcement
- `complete_access_removal` on `auth.users` (AFTER UPDATE OF `deleted_at`) — phase 2 of user removal
- `stamp_audit_actor` on `audit_logs` (BEFORE INSERT, signed-in sessions only) — overwrites `user_id`, `user_email` and `created_at` with the real caller and time

### Audit coverage
Since migration `20261219200122`, clients can no longer write `audit_logs`. The `System can insert audit logs` policy is gone, INSERT/UPDATE/DELETE are revoked from `authenticated` and `anon`, and `log_audit_event` is no longer executable by them. Only these write it:
- **Triggers** (above) cover role and override changes from any client, including the child apps.
- **Security-definer RPCs:** `prepare_user_removal`, the `complete_access_removal` trigger, and `record_access_auth_event`, which the invite and password routes call with the service role.

`audit_logs.server_recorded` is `false` for every row that existed before the migration and `true` for new rows. The audit viewer marks the old rows **Legacy entry · unverified**, because the earlier INSERT policy let any user write rows attributed to themselves. `audit_logs_action_check`, which came from Rhino Code, still restricts `action` to `create`/`update`/`delete`/`toggle_verified`, now plus `invite` and `password_set`. Before the migration, the invite and password audit writes were rejected by this check.

Still not captured: `ip_address` and `user_agent` exist on `audit_logs` and are never populated — triggers cannot see request headers.

### RLS Policy Summary
- `roles` / `permissions` — all authenticated can read; only super_admin (level 100) can modify
- `role_permissions` — admin+ (level 80) can read; only super_admin can modify. A sub-80 user granted `access.manage_users` through an override still cannot read other users' roles or role permissions; the API's permission gate alone does not grant RLS access.
- `user_roles` — users can read their own; admin+ can read all; admin+ can insert/update with hierarchy check (plus the guard trigger). No client DELETE
- `user_permissions` — users can read their own. Clients have no other access: admins read and write through the override RPCs
- `audit_logs` — admin+ can read. Clients have no INSERT/UPDATE/DELETE
- `product_codes` — public can read; editor+ (level 60) can create and edit; QA (level 50) can change only `verified`; admin+ can delete

### Migration

> **Do NOT run `supabase db push` in this repo.** Migrations here are applied by hand in the Supabase SQL editor, so the remote `schema_migrations` table has no record of this repo's numbered migrations. The CLI therefore considers them pending, and a push would re-run `001` against the live database — `CREATE TABLE public.roles` on an existing table and `ALTER TABLE public.user_roles DROP COLUMN role` on the live column. The CLI is linked (`supabase/config.toml` exists) purely for read-only inspection such as `supabase migration list`.
>
> The remote history contains timestamped migrations that do not correspond to files here. They belong to sibling apps sharing this Supabase project. Reconciling histories via `supabase migration repair` would write this repo's version numbers into a `schema_migrations` table another repo also manages. Coordinate across repos before doing that; until then, apply migrations by hand.

**Applying a migration:** open the SQL editor for the project, paste the whole file, run it. Each file wraps itself in `BEGIN`/`COMMIT`, so it fully applies or fully rolls back. Equivalent from the CLI: `supabase db query --remote -f <file>`. It runs the file directly and, unlike `db push`, records nothing in `schema_migrations`. Use `supabase db query --remote --read-only "<sql>"` to inspect production before and after.

- `20261219200122_harden_access_mutations.sql` — applied to production on 2026-12-19. It must ship together with the matching Rhino Access build: the build needs its RPCs, and older builds lose direct override and audit writes once it is applied. Runbook: `supabase/diagnostics/access-mutation-rollout.md`. It is not idempotent (bare `CREATE TABLE`/`FUNCTION`/`TRIGGER`), so never re-run it. `npm run test:db` replays it after the numbered files.
- `20261220002000_reconcile_permission_keys_and_access_grants.sql` — applied to production on 2026-12-19. Production had no duplicate groups, so in practice it only added `permissions_unscoped_key`; the `GRANT`s were already in place. Elsewhere it merges duplicate unscoped permissions into the oldest row, combines their role grants and keeps the winning override, with a deny winning any conflict. It aborts if any other table references `permissions`. Not idempotent (bare `CREATE UNIQUE INDEX`).
- `20261221000000_access_module_registry.sql` — module registration API and first-administrator bootstrap (owner-only functions in `private`). **Not applied to production.** Apply by hand when Phase 1B needs it; runbook in `docs/platform/production-compatibility.md`.
- **Standalone installations** (new customers) do not replay history: `supabase/baseline/access.sql` (cut-off `20261220002000`), then every migration after the cut-off, through `scripts/db/access-db.sh`. Never apply the baseline, the bootstrap stand-ins or `supabase/registrations/rhino.sql` to the shared project. Platform docs: `docs/platform/`; verification: `PHASE-1A-VERIFICATION.md`.
- **Provisioning ledger contract:** `private.platform_migrations` is defined only in `supabase/provisioning/platform-migrations.sql`, published as `provisioningLedger` (version 1) in `supabase/module.json`. rhino-stock and brilliant-platform-database read it from there. Never copy that SQL into a script, never edit the file in place (consumers pin its sha256; a changed table is a new contract version), never number it as a migration, never run it on the shared project. `scripts/db/ledger-contract.mjs` checks the contract before any provisioning. `scripts/db/distribution.sh` lists or copies the files a standalone distribution needs: add any new file the provisioners read. Rules: `docs/platform/phase-1c-handoff.md`
- `supabase/bootstrap/` (`replay.sh`, `before_001.sql`, `before_013.sql`, `README.md`) replays Access's **history** into a disposable database (used by `npm run test:db`). Never run it against the shared project. Its README holds the duplicate-review query to run before applying the permission migration to an existing database.

- `supabase/migrations/001_expand_rbac.sql` — Full migration file. Run in Supabase SQL editor.
- The migration handles: creating new tables, seeding roles/permissions/role_permissions, migrating `user_roles` from varchar `role` to FK `role_id`, dropping and recreating dependent RLS policies on `audit_logs` and `product_codes`, adding RPC functions, triggers, and RLS policies.
- `001` is **run-once and not idempotent** — bare `CREATE TABLE`, and it drops `user_roles.role`. Only run it against a database that has never had it applied.
- `014` records the launcher-card URL change to `*.app.rhinoautoglass.mx`, already applied by hand on 2026-12-10; re-running it sets the same values.
- `009` was removed because its broader `role_permissions` read policy is not live in production and did not complete the below-admin access path. `010` remains for fresh replay: it adds DELETE auditing to `user_roles` and creates the `user_permissions` audit trigger. `011` and `012` are live; `012` now preserves the later deleted-actor fix if replayed. Historical `002`, `003`, and `006` abort when the private hierarchy helper exists, preventing them from restoring older function definitions on production. `013` records production security definitions applied through the sibling repository. Review each migration against live definitions before any production application.
- After running the migration, promote yourself to super_admin:
  ```sql
  UPDATE public.user_roles
  SET role_id = (SELECT id FROM public.roles WHERE name = 'super_admin'),
      assigned_by = user_id
  WHERE user_id = (SELECT id FROM auth.users WHERE email = 'your@email.com');
  ```

---

## Routing & Pages

| Route | Access | Description |
|-------|--------|-------------|
| `/login` | Public | Email/password login |
| `/signup` | 404 while `SIGNUP_ENABLED` is false (invite-only since 2026-12-10) | Self-signup; account has no role until an admin assigns one |
| `/forgot-password`, `/reset-password` | Public | Password reset request and new password (from the email link) |
| `/auth/callback` | Public | Email-link callback (`@rhino-automotive-glass/auth-ui/server`) |
| `/` | Authenticated | Home / app launcher: the apps the user holds a permission in (cards open them in a new tab), then Administration tiles (admins only), then their account and permissions. Everyone lands here after signing in here; admin invites currently land in Rhino Code instead |
| `/account/password` | Authenticated | Change password (current password required) |
| `/users` | `manage_users` | User list with search, invite modal, remove button |
| `/users/[id]` | `manage_users` | User detail: role selector, permission matrix, set password (level 80+), remove |
| `/apps` | `manage_users` | Per-app overview (permission and user counts) |
| `/audit` | `view_audit_logs` | Audit log viewer with filtering |
| `/admin` | Any | Legacy redirect to `/users` |

### API Routes

| Method | Route | Guard | Description |
|--------|-------|-------|-------------|
| GET | `/api/me/permissions` | `requireAuth` | Current user's role + resolved permissions |
| GET | `/api/admin/users` | `manage_users` | List all users with roles |
| GET | `/api/admin/users/[userId]` | `manage_users` | User detail with role permission IDs |
| DELETE | `/api/admin/users/[userId]` | `requireMinLevel(80)` + hierarchy check | Two-phase removal: revoke access, then soft-delete (503 = removal pending, retry the same call) |
| PUT | `/api/admin/users/[userId]/role` | `manage_users` + hierarchy check | Update user's role |
| PUT | `/api/admin/users/[userId]/password` | `requireMinLevel(80)` + hierarchy check | Set a user's password (admin reset; not forced to change) |
| GET/PUT | `/api/admin/users/[userId]/permissions` | `manage_permissions` | Override snapshot with `revision` / revision-checked replace (409 when stale) |
| POST | `/api/admin/users/invite` | `manage_users` + hierarchy check | Invite user by email with role |
| GET | `/api/admin/roles` | `requireAuth` | List all roles |
| GET | `/api/admin/roles/[roleId]/permissions` | `manage_users` | Role's default permission IDs |
| GET | `/api/admin/permissions` | `requireAuth` | List all permission definitions |
| GET | `/api/admin/apps` | `manage_users` | Per-app summary stats |
| GET | `/api/admin/audit` | `view_audit_logs` | Audit log entries. Accepts `q`, `limit` (max 200), `offset`; returns `{data, total, limit, offset, hasMore}`. Search and paging run in SQL via `search_audit_logs()` — filtering in the browser would only search the loaded page and report "no entries found" for records it had not fetched |

---

## UI Components

- `components/Header.tsx` — Sticky dark header: "My Apps", an **Admin** menu (Users, Connected Apps, Audit Log — each shown only with its permission, so regular users never see it), account menu (Change Password, Sign Out), mobile menu
- `components/launcher/` — `ShellBackground` (grid, rhino watermark, drifting blobs), `AppCard` (glass card with per-app accent), `AppIcon`. `lib/launcher/apps.ts`: `getLauncherApps()` picks the active apps of this installation (`Installation.apps`) a user holds at least one permission in, excluding `access` itself, in `connected_apps.sort_order`, and links each only to the installation's own origin for it (`trustedAppUrl`; a foreign stored URL gives a disabled card and is dropped by `/api/me/permissions`); `accentFromColorClass()` turns `connected_apps.color` (`bg-emerald-500`) into the card's accent colour
- `components/ui/Toast.tsx` — Global toast system. Import `toast('success' | 'error' | 'info', message)` from anywhere.
- `components/ui/Modal.tsx` — Reusable modal with escape key + overlay click to close
- `components/SetPasswordModal.tsx` — Admin "Set Password" dialog on `/users/[id]` (type or generate, show, copy); see Admin Password Reset
- `components/ui/RoleBadge.tsx` — Color-coded badge using `ROLE_COLORS` from permissions.ts

### Look

The signed-in shell (`app/(dashboard)/layout.tsx`) uses the dark glass look copied from `../rhino-launcher`: `bg-slate-950`, `ShellBackground`, and the `.app-card` / `.card` / `.btn-*` / `.input-base` classes in `globals.css` (in `@layer components`, so utilities override them). Pages inside it use light text (`text-white`, `text-slate-300/400`) and translucent fills (`bg-white/5`, `border-white/10`). The auth pages keep auth-ui's own light styling, and so does `ChangePasswordForm` on `/account/password`, which sits on a light card. Every border names its colour: there is no global `* { border-color }`, because Next's dev server emits `@layer base` unlayered and a catch-all would beat utilities in dev only.

### Path Alias
`@/*` maps to the project root (configured in `tsconfig.json`).
