# Phase 4B hand-off: setting up a customer's Access

What Platform (`brilliant-platform-database`) and an operator need to set up Access for one customer: how a deployment file becomes Access's settings, who does which step, and what happens when a step fails. Commands are explained in the [customer installation runbook](customer-installation.md). Test results: `PHASE-4B-VERIFICATION.md`.

One Supabase project per customer and environment. Access, and Stock where the customer has it, share that project's Auth. Rhino's own installation is never set up from here.

## 1. The offline check

`scripts/db/onboarding.mjs` needs only Node. It never connects, reads no environment variable and writes no file.

```sh
node scripts/db/onboarding.mjs check   --deployment <v1.json> [--operator <inputs.json>] [--previous <v1.json>] [--installer platform|access]
node scripts/db/onboarding.mjs convert --deployment <v1.json> [--operator <inputs.json>]     # prints the installation file
node scripts/db/onboarding.mjs files                                                          # the files it needs to run from a copy
```

| Exit status | `status` | Meaning |
|---|---|---|
| 0 | `ready` | Complete. `installationFile` is the file for `access-hosted.sh` |
| 3 | `incomplete` | Valid so far. `missing` names every absent input |
| 2 | `refused` | `problems` lists each `{code, field, message}`. No steps, no file |

`check` prints one JSON object on standard output (`contract: "access-onboarding"`, `contractVersion: 1`):

| Field | Content |
|---|---|
| `installation` | `<customer>@<environment>` |
| `problems`, `missing` | See above. A message never repeats a value that may be a secret |
| `installationFile` | The converted file, or `null` |
| `target` | `hosted` or `local`. A local target has no installation file: Platform provisions it |
| `change` | Only with `--previous`: `kind` (`none`, `add-stock`, `update`), the changed `settings`, the changed `accessEnv`, `movesFrom`, `everyoneSignsInAgain` |
| `auth` | Site URL, redirect URLs, closed sign-up, SMTP sender, and the subject and SHA-256 of each of the five templates |
| `cookies`, `invitations` | Cookie mode and domain; the app and callback where invitations land |
| `apps.access.env` | Access's non-secret build settings, valid for `resolveInstallation` and `resolveInviteTarget` |
| `secrets` | Name, reference and only consumer of each secret. Never a value |
| `steps` | Ordered: `id`, `owner` (`operator`, `platform`, `access`), `writes`, `run` or `does`. Exactly one step per module installation has `installsSchema` |
| `notUsed`, `notVerified` | Deployment fields that Access ignores, and what an offline check cannot know |

A new field may be added within version 1. A changed or removed field is a new `contractVersion`. Ignore unknown fields.

Codes: `deployment-version`, `deployment-field`, `rhino-protected`, `project-protected`, `project-mismatch`, `secret-reference`, `origin`, `invite-app`, `cookies`, `branding`, `first-admin`, `environment-mismatch`, `operator-field`, `smtp`, `stock-removal`, `installer`, `installation-file`, `unreadable`.

## 2. Mapping: deployment v1 to Access

The deployment file is the only source of truth. The installation file is generated from it: regenerate it after a change, never edit it.

| Deployment v1 | Installation file | Access build setting | Auth setting |
|---|---|---|---|
| `installation.id` | `customer_id` | `NEXT_PUBLIC_CUSTOMER_ID` | |
| `environment.name` | `environment` | | |
| `supabase.project` | `project_ref` | | the project that is configured; `--confirm` |
| `supabase.url` | `supabase_url`, only for a custom domain | `NEXT_PUBLIC_SUPABASE_URL` | |
| `supabase.anonKey` (reference) | | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | |
| `supabase.serviceRoleKey` (reference) | | `SUPABASE_SERVICE_ROLE_KEY`, Access server only | |
| `supabase.smtp` (reference) | | | `smtp_pass`, given as `ACCESS_SMTP_PASSWORD` |
| `mail.host`, `port`, `user` (optional) | `smtp.host`, `port`, `user` | | `smtp_host`, `smtp_port`, `smtp_user` |
| `mail.sender`, `mail.senderName` (optional) | `smtp.admin_email`, `smtp.sender_name` | | `smtp_admin_email`, `smtp_sender_name` |
| `auth.cookieMode`, `auth.cookieDomain` | `cookie_mode`, `cookie_domain` | `NEXT_PUBLIC_AUTH_COOKIE_MODE`, `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` | |
| `apps.access.origin` | `access_url` | `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_ACCESS_URL` | `site_url` |
| `apps.stock.origin`, if enabled | `stock_url` | `NEXT_PUBLIC_STOCK_URL` | |
| both origins + `/auth/callback` | `redirect_urls` | | `uri_allow_list` |
| `apps.access.inviteApp` | `invite_app` | `INVITE_APP_URL`, only for `stock` | |
| `apps.access.branding.name` | `branding.name`, `product_name` | `NEXT_PUBLIC_BRAND_NAME` | template subjects and texts |
| `apps.access.branding.organization`, `logo`, `authBackground` | `branding.organization`, `logo`, `auth_background` | `NEXT_PUBLIC_BRAND_ORGANIZATION`, `_LOGO`, `_AUTH_BACKGROUND` | |
| `admin.email` | `first_admin_email` | | |
| `installation.website` | checked only: a shared cookie domain must not contain it | | |

Notes:

- `product_name` is the brand name alone ("Bravo", or "Access" without a brand), as Platform already sends it: the templates serve Access and Stock.
- Not used by Access: `installation.name`, both `vercelProject` fields, `apps.stock.productSource`, `labelOrigin` and `branding`.
- The three secret references must differ.

**Access-only:** `apps.stock.enabled: false`. No `stock_url`, one callback, no `NEXT_PUBLIC_STOCK_URL`, no Stock step.
**Access and Stock:** two callbacks and `NEXT_PUBLIC_STOCK_URL`. Stock's own settings are Platform's.
**Stock added later:** only `stock_url` and `redirect_urls` change, and in Access's build only `NEXT_PUBLIC_STOCK_URL`. Nobody is signed out.

### Inputs that deployment v1 does not hold

| Input | Where it comes from |
|---|---|
| SMTP host, port, user, sender address and sender name | The deployment's `mail`, if stated. Otherwise the operator inputs |
| Emails per hour | Operator inputs, `emailRateLimitPerHour`. Default 30 |
| First administrator's **user id** | The project's Auth, after the account is created. `first-admin --user-id` |
| Database connection string | `ACCESS_DB_URL`, in the environment of the runner only |
| Management API token | `SUPABASE_ACCESS_TOKEN`, in the environment of the runner only |

Operator inputs file, for a deployment without `mail`:

```json
{
  "operatorInputsVersion": 1,
  "deployment": "customer-b@production",
  "smtp": { "host": "smtp.mail-provider.example", "port": 587, "user": "customer-b-mailer",
            "adminEmail": "no-reply@customer-b.example", "senderName": "Bravo" },
  "emailRateLimitPerHour": 30
}
```

It names its deployment, so another environment's inputs are refused. It may not repeat a deployment field, state a mail account that the deployment already states, or hold a password.

> `mail` is not in the deployment v1 of Platform's committed revision `cc22ae4`. It was read from Platform's uncommitted Phase 4A work on 2026-12-28 (`mail: {host, port, user, sender, senderName}`, hosted only). Both forms give the same installation file. If 4A ships other names, change `MAIL` in `scripts/db/onboarding.mjs`.

### Fixtures

In `tests/fixtures/onboarding/`. All identities and project refs are synthetic.

| Example | Files | Shows |
|---|---|---|
| `access-only` | `.deployment.json`, `.operator.json`, `.installation.json` | Access alone |
| `standalone-stock` | same | Access and Stock, invitations land in Stock |
| `shared-cookies` | same | `shared` cookies on a dedicated domain |
| `add-stock` | same | `access-only` with Stock added |
| `mail-in-deployment` | `.deployment.json` | `standalone-stock` with its mail account in the deployment. Converts to `standalone-stock.installation.json` |
| `local-stock` | `.deployment.json` | A local Platform target |
| `rejected.json` | `cases` | Each refused example: a base, a JSON merge patch, and the expected `code` and `field` |

Installation files of Phases 1 and 2 (`tests/fixtures/installations/`) stay valid with the same output, and so does the reduced file Platform gives to `auth-config.mjs desired`.

## 3. Who does what

| Step | Owner | Command or action |
|---|---|---|
| Create the empty project | operator | |
| Install Access's and Stock's schema, registrations, ledger rows | **Platform** | Its release. Stock **without** an application URL |
| Configure Auth | **Access** | `access-hosted.sh auth-apply`, `auth-check` |
| Build and deploy Access and Stock, domains, health checks | Platform | `apps.access.env` and the referenced keys |
| Create the first person's account | operator | Dashboard, confirmed, random password. Not an invitation |
| Make them administrator | **Access** | `access-hosted.sh first-admin` |
| First sign-in through "forgot password" | operator and that person | Proves mailbox and delivery |
| Show Stock after its health checks | **Access** | `access-hosted.sh activate stock` |
| Readiness | Access | `access-hosted.sh readiness` |
| Combined security and drift check | Platform | Access's `verify` covers Access alone and exits 3 beside another module |

Access keeps ownership of registration (`private.access_register_*`), of the bootstrap function and of the ledger contract (`supabase/provisioning/platform-migrations.sql`, [Phase 1C hand-off](phase-1c-handoff.md)). Platform calls or runs them, and copies none of them.

### One installer per database

- A database with the schema `brilliant` belongs to Platform. `provision` and `register` refuse it. The check is repeated inside the transaction that would write, so a Platform run that starts in between is noticed too.
- Two runs of Access's installer take turns under one advisory lock. A file that the other run has just applied is not applied again: that run stops and says so.
- `register` refuses Stock once Stock has recorded itself (module `stock`) in the ledger.
- Without Platform, Access's runner installs Access alone. `check --installer access` refuses a deployment with Stock. Hosted Stock has no installer of its own: `rhino-stock`'s accepts local databases only.

## 4. Operator sequence

`F` is the generated installation file and `R` the project ref. Secrets are set in the environment only.

1. `onboarding.mjs check` until it exits 0, then `convert > F`.
2. Create the project. Platform installs the database.
3. `access-hosted.sh auth-apply --config F --confirm R`, then `auth-check --config F`.
4. Deploy Access.
5. Create the first user in Auth, confirmed. `access-hosted.sh first-admin --config F --confirm R --user-id <id>`.
6. That person sets a password through `<access origin>/forgot-password` and signs in.
7. With Stock: deploy it, wait for its health checks, then `access-hosted.sh activate stock --config F --confirm R`.
8. `access-hosted.sh readiness --config F` exits 0. Platform runs `security` and `drift`.

**Stock later:** run `check` with `--previous <the earlier deployment>`, `convert` again, let Platform install Stock without an application URL, then steps 3, 4, 7 and 8. Steps 5 and 6 are not repeated.

`readiness` prints JSON without naming a person, and exits 3 while `waiting` is not empty:

| `waiting` | Next action |
|---|---|
| `database` | Install or finish the database |
| `access-url` | Access's stored address is not the file's: wrong file, or a move |
| `first-admin` | Step 5 |
| `stock-registration` | Stock's module is not installed |
| `stock-activation` | Step 7 |
| `stock-url` | Another address is stored for Stock: run `activate stock` again |

## 5. Launcher and authorization

Showing Stock in the launcher is presentation. It grants nothing, and hiding it removes nothing.

- Stock is registered inactive and without an address. Permissions already count, but there is no card.
- `activate` accepts only the installation file's `stock_url`. A foreign address, another port, a path or an app outside the installation is refused before connecting.
- If a foreign address gets into the table anyway, Access shows the card without a link and `readiness` reports `stock-url`.
- An administrator denies or restores a person's `stock.view.inventory` on `/users/[id]`, or with `PUT /api/admin/users/[id]/permissions`. It needs `access.manage_permissions` (by default only `super_admin`) and works only on people below one's own level. The next check sees it, without a new sign-in.

**Stock enforces Stock reads.** Access answers `user_has_permission('stock', 'view', 'inventory')` with `false` after a denial. At Stock revision `f6c8d93`, Stock's read policies look at the role level instead (10 or higher), so a denied viewer can still read pieces directly through the API. That is an open item of Stock's, already recorded in Platform's Phase 3 hand-off.

## 6. Failure and recovery

| What happened | State | What to do |
|---|---|---|
| Invalid input, wrong confirmation, protected project, another project's database URL | Nothing was contacted | Correct and repeat |
| `auth-apply` refused | Nothing was changed: the current settings are read first | Read the message. Usually it is the file of another environment |
| `auth-apply` failed, lost its answer or was stopped | Unknown until checked. No file is left behind | `auth-check`, then `auth-apply` again |
| `provision` stopped | Every finished file is recorded, the open one is rolled back | The same command again |
| The account exists, but `first-admin` did not finish | A person without a role | The same command again |
| `first-admin` succeeded and its answer was lost | Administrator and audit row exist | The same command again: `"status": "unchanged"` |
| `first-admin` refused: an administrator exists | Unchanged | Never force it. That administrator assigns the next one in Access |
| `activate` failed | Address and visibility change together or not at all | The same command again |
| Stock must disappear quickly | | `deactivate stock`. Data and permissions stay |

> For Platform's checklist: at Access `9a96531` a second `first-admin` for the same person is **refused**. With this phase it succeeds with `"status": "unchanged"` and changes nothing; only **another** person is refused. A check that "the same command must now be refused" (Platform's Phase 4A draft, evidence `secondBootstrapRefused`) must change when Platform selects a newer Access revision. The SQL function itself is unchanged and still refuses.

## 7. Protections

- The shared Rhino project and the project this repository is linked to are refused for every command (`scripts/db/protected-projects`), the offline check included.
- A project whose Auth settings already hold a Rhino address is refused.
- A project or database that is set up for another address is refused for every write. A deliberate move names the old address: `--replace-site-url`.
- A stored SMTP password is kept only while SMTP host and user stay the same.
- Secrets come from the environment, go to `curl` and `psql` through private files or the environment, and are never printed. The private directory is removed on exit, also when the run is stopped (a `kill -9` cannot be caught).
- The service role key is used by the Access server only. No runner command needs it.
- Every customer build contains Rhino's public project ref and Rhino's app addresses as constants: they are the rule that refuses them (`app/lib/installation.ts`), not a connection. A check for foreign values in a build must look for a configured address or key, or allow these constants.

## 8. What Supabase Auth does on its own

Seen on the local stack (Supabase CLI 3.0.0). Not checked on a hosted project:

- Besides the allowlist, Auth accepts a `redirect_to` on the **Site URL's own host** (any port and path, same scheme) and on **loopback** addresses. Another customer's address, a look-alike host and a private address fall back to the Site URL. So Access's host must serve nothing but Access.
- An invitation without `redirect_to`, as the dashboard sends it, links to the Site URL itself and does not reach `/auth/callback`.

## 9. Changed inputs

| Input | Change |
|---|---|
| Database: baseline, migrations, `supabase/module.json`, ledger contract, `install-plan.sh`, SQL test files | **None.** Platform's locked files keep their hashes |
| `scripts/db/auth-config.mjs` | New optional keys and commands, stricter SMTP and host checks. Same output for existing valid files. Still runs alone with `supabase/auth-templates/` |
| `scripts/db/onboarding.mjs` | New. Listed in `scripts/db/distribution.sh` |
| `scripts/db/access-hosted.sh`, `scripts/db/lib/install.sh` | New `readiness`; the refusals above |
| App code, dependencies, Auth templates, Auth UI | None |

An installation file that passed before is refused now if its hosted address is an IP address or a single label, or its SMTP values could not have worked or name Rhino.

## 10. Only a hosted project can show

- The real Management API: accepted fields, limits and the read-back
- SMTP login, SPF, DKIM and DMARC, and real delivery. Local tests capture mail and prove only its content and links
- Platform's hosted database executor, which does not exist yet
- DNS, certificates, Vercel settings, and `Secure` cookies over HTTPS, shared cookies included
- The redirect behavior of section 8 on the hosted Auth version
