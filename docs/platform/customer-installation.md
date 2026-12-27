# Installing Access for a customer

One Supabase project and one Vercel deployment per customer. Nothing in this runbook touches the shared Rhino project: `scripts/db/access-hosted.sh` refuses it (`scripts/db/protected-projects`), as well as the project this repository is linked to.

## What you need

- A new, empty Supabase project for the customer, and its project ref (20 lowercase letters).
- The customer's domains: one for Access (e.g. `access.customer.com`), one per module app.
- SMTP credentials for a sender on the customer's domain. Without custom SMTP, Supabase emails only members of your Supabase organization, 2 per hour, so invitations to the customer's staff never arrive.
- A Supabase personal access token (`SUPABASE_ACCESS_TOKEN`), and the project's database connection string (`ACCESS_DB_URL`, direct connection or **session** pooler, port 5432).
- Docker is not needed; `psql`, `jq`, `curl`, `node` and `shasum` are.

Secrets only ever go in environment variables. Keep them out of shell history (for example `read -rs ACCESS_DB_URL && export ACCESS_DB_URL`).

## 1. The installation file

One JSON file per customer, kept with the customer's operations records, not in this public repository. Template: `tests/fixtures/installations/customer-example.json` (Phase 2; `example.json` is the Phase 1 form, still accepted).

```json
{
  "project_ref": "abcdefghijklmnopqrst",
  "customer_id": "customer",
  "product_name": "Customer Access",
  "access_url": "https://access.customer.com",
  "stock_url": "https://stock.customer.com",
  "redirect_urls": [
    "https://access.customer.com/auth/callback",
    "https://stock.customer.com/auth/callback"
  ],
  "smtp": { "host": "smtp.provider.com", "port": 587, "user": "apikey",
            "admin_email": "no-reply@customer.com", "sender_name": "Customer Access" },
  "email_rate_limit_per_hour": 30
}
```

`node scripts/db/auth-config.mjs validate <file>` checks it. It refuses:

- any Rhino address (`*.rhinoautoglass.mx`, `rhino-*.vercel.app`): a Rhino host in a customer's allowlist would hand that customer's email-link tokens to Rhino
- wildcards, queries and fragments
- an allowlist without Access's own callback
- a missing `smtp` section
- an SMTP password in the file
- with `customer_id` (the apps' `NEXT_PUBLIC_CUSTOMER_ID`, never `rhino`): any allowlist entry other than the callbacks of `access_url` and, if set, `stock_url`
- a `stock_url` equal to `access_url`, with a path, or without its callback in the allowlist

`customer_id` and `stock_url` are optional for compatibility, but every Phase 2 deployment needs `customer_id`: `node scripts/db/auth-config.mjs app-env <file> [access|stock]` prints the non-secret build settings of each app from it (see [Access deployment](access-deployment.md)). Leave `stock_url` out when the customer has no Stock.

## 2. Auth settings

```sh
export SUPABASE_ACCESS_TOKEN=…  ACCESS_SMTP_PASSWORD=…
npm run db:hosted -- auth-apply --config customer.json --confirm <ref>
npm run db:hosted -- auth-check --config customer.json       # read-only
```

`auth-apply` sets, through the Management API:

- sign-ups off
- Site URL = `access_url`
- Redirect URLs = `redirect_urls`
- email confirmations on
- minimum password length 6
- the SMTP sender and the email rate limit
- the five email templates from `supabase/auth-templates/`, which build every link from `{{ .RedirectTo }}`

It then re-reads the settings and fails if any differ. Later runs may omit `ACCESS_SMTP_PASSWORD` to keep the stored one. `auth-check` prints the keys that differ, never their values.

## 3. Database

```sh
export ACCESS_DB_URL=…
npm run db:hosted -- plan --config customer.json                      # read-only
npm run db:hosted -- provision --config customer.json --confirm <ref>
```

Both commands first check the ledger contract in `supabase/module.json`, before connecting. `provision` refuses a database that already holds tables but no provisioning ledger. It applies the baseline and every later Access migration, each in one transaction with its ledger row. It then sets Access's launcher URL to `access_url`. Running it again applies only what is missing, so the same command upgrades an installation after a release.

## 4. First administrator

Create the customer's first administrator in the project's dashboard (Authentication → Add user → Create new user, with auto-confirm), or invite them there. Copy the user id, then:

```sh
npm run db:hosted -- first-admin --config customer.json --confirm <ref> --email admin@customer.com --user-id <uuid>
```

This is refused once any administrator exists. Everyone else is invited from Access itself.

## 5. Vercel deployment

A new Vercel project from this repository, with its own domain (`access_url`). Environment variables:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_CUSTOMER_ID` | `customer_id` |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_ACCESS_URL` | `access_url` (both required) |
| `NEXT_PUBLIC_STOCK_URL` | `stock_url`, only when the customer has Stock |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | the customer project's |
| `NPM_TOKEN` | GitHub token with `read:packages` (auth-ui) |
| `NEXT_PUBLIC_BRAND_NAME` | e.g. `Customer` → "Customer Access" |
| `NEXT_PUBLIC_BRAND_ORGANIZATION` | footer legal name (optional) |
| `NEXT_PUBLIC_BRAND_LOGO`, `NEXT_PUBLIC_BRAND_AUTH_BACKGROUND` | a path under `/public` or an https URL (optional) |
| `INVITE_APP_URL` | leave unset: invitations land in this Access. Only the customer's own Stock origin is accepted |
| `NEXT_PUBLIC_AUTH_COOKIE_MODE` | leave unset (host-only cookies); `shared` only with a dedicated customer domain in `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` |

`app-env` prints the first rows. Each environment (production, a preview environment) is its own build with its own origin: a build answers 400 on any other host. A missing or conflicting value fails the build; full rules in [Access deployment](access-deployment.md).

Without branding variables the app is neutral ("Access"); it never shows Rhino's brand. A bad branding value fails the build. Never put a customer's Access under `*.app.rhinoautoglass.mx`: auth-ui shares session cookies across that zone with every Rhino app.

## 6. Modules and verification

```sh
npm run db:hosted -- register path/to/module/register.sql --config customer.json --confirm <ref>
npm run db:hosted -- activate stock --url https://stock.customer.com --config customer.json --confirm <ref>
npm run db:hosted -- verify --config customer.json     # ledger + security invariants, rolled back
npm run db:hosted -- status --config customer.json
```

The `rhino` registration profile is refused for customer projects. `verify` runs `tests/security.sql` inside a transaction that is always rolled back. It covers Access objects only: a module's functions need the module's own security check (see [Phase 1B hand-off](phase-1b-handoff.md)).

## Upgrading every customer

After a release that adds an Access migration, for each customer: `plan`, then `provision --confirm <ref>`, then `verify`. The ledger refuses an edited migration, a gap, or an unknown version.

## How it is tested

- `npm test` (`tests/hosted.test.ts`) checks every refusal, all before any connection: protected projects, missing confirmation, foreign database URLs, the transaction pooler, the Rhino profile, bad installation files and a foreign Management API address. It also runs `auth-apply` / `auth-check` against a loopback stand-in for the Management API.
- `npm run test:integration` installs local environment b through `access-hosted.sh`, the way a customer project is installed, from a clean copy made by `scripts/db/distribution.sh`, and environment a through the local runner. The two catalog snapshots must be identical. `tests/integration/hosted.test.ts` then checks `plan`, `verify`, idempotent re-provisioning and the single first administrator. `tests/integration/invite.test.ts` follows a real invitation email from the repository's templates through `/auth/callback` to a chosen password, and `tests/integration/deployment.test.ts` covers recovery, expiry, sign-out, the Stock invitation target and refused targets with each stack's own deployment identity.
- Not tested here: a real hosted project and the real Management API, which needs a paid Supabase project. Do the first customer installation with `plan` and `auth-check` at every step.
