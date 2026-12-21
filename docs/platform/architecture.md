# Platform architecture (Phase 1A)

Rhino Access is the identity, authorization and application-registry foundation for a family of business apps. Phase 1A makes it installable on its own, on a fresh Supabase project, with no dependency on Rhino Code, Stock, Origin, Catalog, Plan or any other business app.

## Settled decisions

| Decision | Consequence |
|---|---|
| Siloed multi-tenancy: one Supabase project per customer | A customer's apps share that customer's project. Data, Auth users, sessions, signing keys and secrets are never shared between customers. |
| Separate deployments per customer | Each customer has its own Vercel deployment and environment configuration (URLs, keys). |
| One codebase per app; existing repositories kept | Access stays in `rhino-access`. Each business app keeps its own repository and its own database module. No monorepo, no central platform repository in Phase 1A. |
| Supabase + PostgreSQL + Next.js + TypeScript | No backend framework replacement. Authorization lives in PostgreSQL (RLS and `SECURITY DEFINER` functions) and is shared by every app through the same database. |
| No `tenant_id` | Isolation comes from separate projects, not from row filtering. |
| Existing Rhino production stays as it is | Rhino keeps its historical migrations. New installations use a clean baseline. Both paths share every migration written after the baseline cut-off. See [migration strategy](migration-strategy.md). |

The ChatGPT conversation linked in the Phase 1A brief could not be read (it renders only for signed-in users). This document follows the decisions restated in the brief.

## Components

```
customer Supabase project (one per customer)
├── auth.*                         Supabase Auth (users, sessions, ES256 signing keys)
├── public  (exposed by PostgREST)
│   ├── Access tables              roles, permissions, role_permissions, user_roles,
│   │                              user_permissions, connected_apps, audit_logs
│   ├── authorization contract     user_has_permission, get_my_permissions, ...
│   ├── Access admin RPCs          access_target_levels, replace_user_permission_overrides, ...
│   └── module objects             each business app's own tables, policies and functions
└── private (never exposed)
    ├── Access internals           hierarchy_level, guards, audit stamping, pending removals
    ├── registration API           access_register_app, access_register_permission, ...
    ├── first-admin bootstrap      access_bootstrap_first_administrator
    └── platform_migrations        provisioning ledger (module, version, checksum)
```

- **Access database module.** `supabase/baseline/access.sql` (the clean baseline), the migrations after its cut-off (`supabase/migrations/2026122100…`), and the manifest `supabase/module.json`. See [database ownership](database-ownership.md).
- **Authorization contract.** A small set of functions every app calls with the signed-in user's JWT. Defined in [authorization contract](authorization-contract.md).
- **Registration API.** Owner-only functions with which an app's own migration registers its application row, permissions and default role grants. See [module registration](module-registration.md).
- **Provisioner.** `scripts/db/access-db.sh` installs Access into a disposable local Supabase stack, records each file in a ledger and refuses unsafe targets. The Phase 1C platform provisioner reuses the same files, plan (`scripts/db/install-plan.sh`) and ledger. See [standalone provisioning](standalone-provisioning.md).
- **Provisioning ledger contract.** `supabase/module.json` publishes the ledger's canonical SQL (`provisioningLedger`, version 1: `supabase/provisioning/platform-migrations.sql`). Every provisioner, here and in other repositories, uses that file. See [Phase 1C hand-off](phase-1c-handoff.md).
- **Access web app.** The Next.js app in this repository: user and role administration, overrides, audit viewer and launcher. It talks to the database only through the user's session (RLS) and, for Auth Admin operations, the service role on the server.

## Data flow for an authorization decision

1. The browser signs in through Supabase Auth and holds a session (a JWT signed with the project's own key).
2. A business app's server or browser calls PostgREST with that JWT. RLS policies on its own tables call `public.user_has_permission('<app>', '<action>', '<resource>')` or `public.current_user_hierarchy_level()`.
3. Those functions read Access's tables with `SECURITY DEFINER`, under a pinned `search_path`. The result is the union of role grants and user grants, minus explicit denials (a deny always wins).
4. Nothing crosses projects: another customer's JWT is rejected by this project's Auth and PostgREST (`tests/integration/isolation.test.ts`).

## Launcher and application registry

`public.connected_apps` holds presentation metadata: name, colour, order, URL and `is_active`. `is_active` affects **presentation only**. It decides what the launcher and admin listings show, never what a user may do. A permission keeps working while its app is inactive, and holding a permission does not make an app appear. See [module registration](module-registration.md#activation-and-the-launcher).

## Phases

| Phase | Scope | State |
|---|---|---|
| 1A | Standalone Access database foundation, module contracts, Stock contract, local provisioning, tests | This work |
| 1B | Stock database module (consumes the contract; rhino-stock already has work in progress against it) | Next. See [Phase 1B hand-off](phase-1b-handoff.md) |
| 1C | Provisioning of customer projects (reuses the Access plan, ledger and registration API) | In brilliant-platform-database. Access's side: [Phase 1C hand-off](phase-1c-handoff.md) |
| 2–5 | Other modules, onboarding, billing, consolidation | Later |
