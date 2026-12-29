# Deploying Access: installation identity (Phase 2A)

The same Access source is deployed for Rhino, for a customer with Stock and
for a customer without Stock. What a build is comes only from its build-time
settings, validated by `app/lib/installation.ts` (server, browser and
`next.config.ts` read the same values). Nothing is inferred from the request's
host, headers, query string or branding, and nothing falls back to another
installation: a missing or conflicting setting fails the build.

One customer per Supabase project. One build per app and environment
(`NEXT_PUBLIC_*` values are inlined at build time, so a build only answers on
the origin it was built for).

## Settings

| Variable | Customer deployment | Rhino (`rhino-legacy`) |
| --- | --- | --- |
| `NEXT_PUBLIC_CUSTOMER_ID` | required, lowercase slug (3–40), never `rhino` | `rhino` |
| `NEXT_PUBLIC_AUTH_COOKIE_MODE` | unset (host-only) or `shared` | `rhino-legacy` |
| `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` | only with `shared`: the customer's own dedicated domain | unset |
| `NEXT_PUBLIC_SITE_URL` | required, equal to `NEXT_PUBLIC_ACCESS_URL` | optional: Rhino's Access origin or `http://localhost:<port>` |
| `NEXT_PUBLIC_ACCESS_URL` | required, origin only | optional, must be `https://app.rhinoautoglass.mx` |
| `NEXT_PUBLIC_STOCK_URL` | only when the customer has Stock; origin only, not Access's | optional, must be Rhino Stock's |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the customer's project | Rhino's project |
| `SUPABASE_SERVICE_ROLE_KEY` | server only (admin routes) | same |
| `INVITE_APP_URL` | optional: an enabled app of this installation (its Stock) | `https://code.app.rhinoautoglass.mx` |
| `NEXT_PUBLIC_BRAND_*` | optional looks (name, organization, logo, background) | `NEXT_PUBLIC_BRAND_PROFILE=rhino` |

Every origin is `https://host` without path, query, fragment, port or
credentials. `http://localhost:<port>` (and `*.localhost`) is accepted only in
explicit loopback tests, and loopback apps only talk to a loopback project
(and the reverse). Error messages name the variable, never its value.

Refused at build time (examples; `tests/installation.test.ts` has the full
list): a missing customer ID or origin; `SITE_URL` different from
`ACCESS_URL` (an Access build configured as Stock); Stock equal to Access; a
customer on Rhino's project ref or on a `*.rhinoautoglass.mx` origin; a
publishable key that is a secret or service key, or a JWT anon key of another
project; `rhino-legacy` with any other customer ID; Rhino URLs that contradict
Rhino's mapping; `NEXT_PUBLIC_BRAND_PROFILE=rhino`, Rhino's logo, background
or `rhinoautoglass.mx` images for a customer; an `INVITE_APP_URL` outside the
installation. The admin client additionally checks, before any privileged
call, that the service key is a service key of the same project as the anon
key, and refuses to run in a browser.

Example settings without secrets: `tests/fixtures/deployments/` (profiles A,
B, C, a hosted customer, Rhino). For a hosted customer they come from the
installation file: `node scripts/db/auth-config.mjs app-env <installation.json> [access|stock]`.

## Branding

Branding is looks only: it never selects a project, a cookie, an app or a
permission. Without `NEXT_PUBLIC_BRAND_*` a customer gets the neutral
"Access" with the neutral shield (`/branding/icon.svg`) and the neutral
background. `NEXT_PUBLIC_BRAND_NAME=Acme` gives "Acme Access" in the title,
header, metadata and the Spanish auth screens; a custom logo is also the tab
icon. Brand fixtures: `tests/fixtures/brands/`.

Limitation: the client bundle of a customer build still contains Rhino's
compatibility constants (the Rhino app origins, the `rhino` brand profile
text, and auth-ui's legacy cookie zone). They are never rendered or used for a
customer; removing them needs a build-time split.

## Sessions and cookies

- Customers: host-only cookies named `sb-<customer>-<hash of the site origin>-auth-token`
  (set-password cookie `…-set-password`, HttpOnly, 30 minutes). Two
  installations, or Access and Stock of one installation, never share a
  cookie, even on the same host with different ports.
- `shared` mode (`sb-<customer>-auth-token` on `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN`)
  needs a dedicated customer domain that covers exactly its apps; hosting
  suffixes (`vercel.app`), the public website or Rhino's zone are refused.
- Rhino keeps its 0.9.x behavior through `rhino-legacy`: the cookie shared
  under `app.rhinoautoglass.mx`, host-only elsewhere, and sign-out with
  Supabase's default scope. Moving Rhino to deployment mode renames its
  cookies (everyone signs in again): a separate decision, not part of this
  release.
- The proxy and `/auth/callback` answer `400 Esta dirección no corresponde a esta aplicación.`
  on any host but the site, before reading cookies or calling Supabase. A link
  opened on another app or installation therefore consumes nothing.
- Customer sign-out uses `scope: "local"`: it ends this browser's session
  only, and clears this installation's cookie only.

## Supabase Auth settings of a customer project

Written by `npm run db:hosted -- auth-apply` from the installation file
(`docs/platform/customer-installation.md`):

- Site URL: `access_url`.
- Redirect URLs: exactly the callbacks of the installation's apps,
  `<access_url>/auth/callback` and, with Stock, `<stock_url>/auth/callback`.
  With `customer_id` in the file, any other entry is refused.
- Email templates from `supabase/auth-templates/`, all
  `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=<type>`; sign-up off;
  custom SMTP.

The shared Rhino project is never configured by this tooling; its templates
and settings stay hand-managed.

## Email links

All links land on `/auth/callback` of the app that sent them.

- **Invitation:** this Access by default (`getAuthCallbackUrl(deployment)`).
  `INVITE_APP_URL` is accepted only when it is exactly the origin of an
  enabled app of this installation (a customer's Stock; Rhino's mapped Code,
  Origin, Stock, Plan or Catalog). Anything else, including a path or another
  customer's Stock, fails the build and makes the invite route answer 500
  before any mail is sent or account created.
- **Recovery:** the forgot-password screen sends this installation's callback.
  Recovery and invite links go to `/reset-password` with the set-password
  cookie; the password is set with that session.
- **Expired or used links** land on `/login?error=link_invalid` with a fixed
  Spanish message; nobody is signed in.
- **Email change:** Access has no screen for it. A client that changes the
  email must pass `emailRedirectTo` = this installation's callback; without
  it Supabase uses the Site URL (this Access's home), where the link is not
  verified. Verified locally: both secure-change links target the callback,
  the first one completes the change, the other is then refused.
- **Previews:** a preview build with production settings answers 400 on its
  preview host. A customer preview environment needs its own settings: its
  own stable domain as `SITE_URL`/`ACCESS_URL` and a non-production project
  whose Redirect URLs list that callback. Rhino's previews (legacy mode) work
  as before.

## Launcher

A card appears only for an app that is part of the installation (Access and,
when enabled, Stock; for Rhino its trusted mapping of seven apps), active in
`connected_apps`, and in which the user holds a permission. The card links
only to the installation's own origin for that app: a stored URL on another
origin is dropped by `/api/me/permissions` before it reaches the browser and
the card is shown disabled ("Its address is not part of this installation").
An app outside the installation never gets a card, whatever the database
says; `/apps` marks it "Not part of this installation". None of this grants
or removes access: the apps check permissions themselves. Roleless users stay
roleless (`role: null`, no cards), distinct from viewers.

## Rhino rollout (production compatibility)

Rhino's Vercel project must get, for Production, Preview and Development,
**before** this change is merged (and a developer's `.env.local`, or
`npm run dev` stops with the same error):

```
NEXT_PUBLIC_CUSTOMER_ID=rhino
NEXT_PUBLIC_AUTH_COOKIE_MODE=rhino-legacy
```

`NEXT_PUBLIC_BRAND_PROFILE=rhino` and `INVITE_APP_URL=https://code.app.rhinoautoglass.mx`
stay as they are. Without the two new variables the build fails with
`NEXT_PUBLIC_CUSTOMER_ID: is required` (safe: the running deployment stays).
Nothing changes in the shared Supabase project. Rollback: redeploy the
previous build; the two variables are ignored by older builds.

## Dependency

Requires `@rhino-automotive-glass/auth-ui` 0.10.0 (the `/deployment` entry,
`createAuthProxy({ deployment })`, `createAuthCallbackHandler({ deployment })`
and the screens' `deployment` prop). `package.json` requires `^0.10.2`, which also
checks that `NEXT_PUBLIC_SUPABASE_URL` is a plain origin and fits the app (local with local, hosted with hosted).

For a customer described by a Platform deployment file, `node scripts/db/onboarding.mjs check` prints these settings and refuses a wrong combination before anything is built or configured ([Phase 4B hand-off](phase-4b-handoff.md)).

## Local testing

- `npm test`: unit tests (mocked Supabase), including every refusal above.
- `npm run test:integration`: real Auth, PostgREST and Mailpit on the
  disposable stacks; `a` is Access only (`local-a`), `b` is Access and Stock
  (`local-b`, Stock callback `http://localhost:3001`).
- `npm run test:app -- …` (`scripts/test/local-app.mjs`): one build for one
  installation, served on `http://localhost:<port>` against an already
  provisioned disposable project, optionally with the browser smoke suite
  (`tests/browser/smoke.test.mjs`, system Chrome over the DevTools protocol).

```bash
# Stacks with the profile origins (operator setup, outside the entry point)
npm run db:rebuild -- --env a --access-url http://localhost:3301 --stock-url http://localhost:3201
bash scripts/db/access-db.sh auth-user --env a --email smoke-admin@example.test --password "$ADMIN_A"   # prints user_id=…
npm run db:first-admin -- --env a --email smoke-admin@example.test --user-id <id>
npm run db:register -- tests/fixtures/modules/stock.sql --env a
bash scripts/db/access-db.sh activate stock --url http://localhost:3201 --env a

# Check only, then build + serve + smoke
npm run test:app -- --target access-local:a --customer customer-a --origin http://localhost:3301 \
  --stock-url http://localhost:3201 --check
SMOKE_ADMIN_EMAIL=smoke-admin@example.test SMOKE_ADMIN_PASSWORD="$ADMIN_A" \
  npm run test:app -- --target access-local:a --customer customer-a --origin http://localhost:3301 \
  --stock-url http://localhost:3201 --brand tests/fixtures/brands/acme.env --expect-stock-card --smoke

# Two installations at once: serve one (prints a peer file), smoke the other against it
… --serve        # profile B on 3302
… --smoke --peer /tmp/access-app-customer-b-3302-…/peer.json
```

The entry point refuses remote targets, an origin the target's Auth would not
send links to, a port something already listens on, and Platform evidence
that does not match its containers. It builds in a fresh temporary copy with
only the listed variables (no `.env` file), binds `127.0.0.1`, and stops only
the server it started. Stop it with Ctrl-C or SIGTERM; a SIGKILL leaves its
temporary directory (`/tmp/access-app-…`, with the peer file) to delete by
hand. For a Platform customer: `--target platform:<platform>/.local/<customer>/owner.json`
with `ACCESS_TEST_ANON_KEY` and `ACCESS_TEST_SERVICE_ROLE_KEY` set to that
customer's local keys.
