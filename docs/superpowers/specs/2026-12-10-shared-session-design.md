# Shared sign-in across the Rhino apps (design)

Status: draft for approval, 2026-12-10.

## Why

All Rhino apps already share one Supabase project, so one email and password works everywhere. But each app keeps its own session: open another app from the Rhino Access launcher and you get its login page again. Signing out of one app leaves the others signed in.

The cause is the hosting addresses. Each app lives on its own `*.vercel.app` host. `vercel.app` is on the Public Suffix List, so browsers never let one cookie cover two of those hosts, whatever the code does.

The goal is to sign in once, have every app see you as signed in (including from bookmarks), and sign out once for all of them.

## Decisions already made

- **Domain: `app.rhinoautoglass.mx`.** Rhino Access is the hub at `app.rhinoautoglass.mx`. Every other internal app is at `<name>.app.rhinoautoglass.mx`.
- **Session cookie scope: `app.rhinoautoglass.mx` and its subdomains only.**
  - The public site (`rhinoautoglass.mx`, `www`) runs GTM and PostHog. It never receives the cookie and cannot read it.
  - Supabase session cookies are readable by page scripts (the browser client needs that), so keeping them away from the public site matters.
- **`rhinoautoglass.com` stays unused for now**, free for a possible public site later.
- **Option A (one-time sign-in links from the launcher) is dropped.** A shared cookie makes it unnecessary.

## Goals

- One sign-in covers all six apps on the new addresses: access, origin, code, plan, catalog, stock.
- Signing out in any app signs out of all of them.
- Bookmarks and typed addresses work without signing in again.
- Invites keep landing in Rhino Code, as today.
- Permissions are unchanged: each app still checks `user_has_permission`.

## Non-goals

- No new identity provider (OAuth server, Google, Entra). One Supabase project is already one identity.
- No change to Supabase email templates. They keep using `{{ .RedirectTo }}`.
- No RBAC or database schema change.
- Localhost and Vercel preview deployments keep a separate session per app, as today.

## Anti-goals

These would make the work a failure even if sign-in technically works:

- The session cookie reaching the public site.
- Users signed out at random because two apps refresh the same session.
- Existing links breaking during the move: emails already sent, bookmarks, Rhino Origin's and Rhino Stock's server calls to Rhino Code's API.

## Approaches considered

1. **Shared cookie on our own domain (chosen).** True single sign-on with no extra servers. It costs a domain move and a small change to auth-ui and to every app.
2. **One-time sign-in links handed off from the launcher (option A).** Works on `vercel.app`, but only when entering through the launcher. Bookmarks still ask for a sign-in, and sign-out stays per app. Dropped.
3. **Central identity provider (OAuth/OIDC).** Each app would redirect to a login server and receive its own session. That is the standard answer when apps cannot share a domain or a user database. Here they can share both, so it adds parts for no gain.

## How it works

Supabase's session cookie is named after the project (`sb-<project-ref>-auth-token`, split into `.0`, `.1` chunks when large). No app sets a custom `storageKey` or cookie name (checked on every repo's `main`), so all six already use the same name.

`@supabase/ssr` accepts `cookieOptions.domain` on both `createServerClient` and `createBrowserClient`, and applies it when it writes and when it deletes cookies (checked in its source). With `domain: 'app.rhinoautoglass.mx'`, every app under the zone reads and writes the same session.

All six apps are on auth-ui (`^0.7.3`/`^0.7.4`; Stock moved today) and on `@supabase/ssr ^0.8.0`.

### The cookie domain is applied only on the new addresses

A cookie whose `Domain` doesn't match the current host is rejected by the browser. Setting the domain unconditionally would therefore break sign-in on `*.vercel.app`, previews and localhost. So the domain is applied only when the request's host is `app.rhinoautoglass.mx` or ends in `.app.rhinoautoglass.mx`. Everywhere else, cookies stay host-only, exactly as today.

This makes the code change safe to ship before the domains exist.

## Changes

### 1. auth-ui 0.8.0 (`../rhino-auth-ui`)

- **New, exported from both entry points:**
  - `AUTH_COOKIE_DOMAIN = 'app.rhinoautoglass.mx'`
  - `getAuthCookieOptions(host: string | null | undefined): { domain?: string }`, which returns `{ domain: AUTH_COOKIE_DOMAIN }` only when the host (port stripped) matches the zone.
  - My call: a constant in the package rather than an env var per app. An app that missed the env var would silently fall back to its own session, a confusing failure. auth-ui is already Rhino-specific (it holds `MIN_PASSWORD_LENGTH`).
- **`updateAuthSession`** passes `cookieOptions: getAuthCookieOptions(request.nextUrl.hostname)` to `createServerClient`.
- **`clearAuthCookies`** (the `refresh_token_not_found` cleanup) deletes with the same domain. A deletion without `Domain` does not remove a domain cookie, so the stale session would stay.
- Tests for host matching: the zone itself, a subdomain, `evil-app.rhinoautoglass.mx`, `app.rhinoautoglass.mx.evil.com`, `*.vercel.app`, `localhost:3000`, and null.
- `skills/rhino-auth-ui/SKILL.md` gets a section on the shared cookie.

### 2. Each app (six small PRs, same shape)

- **Browser client:** pass `cookieOptions: getAuthCookieOptions(typeof window === 'undefined' ? undefined : window.location.hostname)`. Client components also render on the server, where `window` is missing; the helper then returns `{}`.
- **Server client:** pass `cookieOptions: getAuthCookieOptions((await headers()).get('host'))`.
- **Any other `createServerClient`:** for example Catalog's `src/app/auth/signout/route.ts`.
- Upgrade to auth-ui `^0.8.0`.

The files are:

| App | Browser client | Server client | Other |
|---|---|---|---|
| access | `app/lib/supabase/client.ts` | `app/lib/supabase/server.ts` | |
| origin | `src/app/lib/supabase/client.ts` | `src/app/lib/supabase/server.ts` | |
| plan | `src/lib/supabase/client.ts` | `src/lib/supabase/server.ts` | |
| catalog | `src/lib/supabase-browser.ts` | `src/lib/supabase-server.ts` | `src/app/auth/signout/route.ts` |
| code | `app/lib/supabase/client.ts` | `app/lib/supabase/server.ts` | proxy uses `updateAuthSession` (covered by auth-ui) |
| stock | `src/app/lib/supabase/client.ts` | `src/app/lib/supabase/server.ts` | old `src/app/api/auth/callback/route.ts` left from before auth-ui: leave alone |

On `*.vercel.app` nothing changes: same host-only cookies, same behaviour. Each PR is verified there (sign in, sign out, reset password) before the domains go live.

### 3. Domains (user)

The names are my proposal. `catalog` is the internal Rhino Catalog app (`rhino-catalog`), not the public landing catalog.

1. **Vercel:** in each project's Settings → Domains, add its name:
   - `app.rhinoautoglass.mx` → rhino-access
   - `origin.app.rhinoautoglass.mx`
   - `code.app.rhinoautoglass.mx`
   - `plan.app.rhinoautoglass.mx`
   - `catalog.app.rhinoautoglass.mx`
   - `stock.app.rhinoautoglass.mx`
2. **Cloudflare (rhinoautoglass.mx zone):** add the CNAME records Vercel shows for each name.
   - Set them to DNS only (grey cloud). My call: Vercel issues the certificates and runs its own CDN, and a second proxy in front adds a layer that can interfere. I did not find Vercel guidance on this to cite.
   - Don't touch the existing `rhinoautoglass.mx`, `www` or MX records.
3. Wait for Vercel to show each domain as valid with a certificate.

Steps 1–3 must come after section 2 is deployed. Then the first cookie ever written on the new hosts already carries the zone domain, and no host-only copy with the same name exists to shadow it.

### 4. Supabase Auth settings (user)

- **Redirect URLs:** add `https://app.rhinoautoglass.mx/auth/callback` and `https://<name>.app.rhinoautoglass.mx/auth/callback` for the five others. Keep the old `vercel.app` entries until step 6.
- **Site URL:** set to `https://app.rhinoautoglass.mx`. Today it points at Rhino Code on `vercel.app`. It is the fallback for any unlisted redirect, so the hub is the safe value.

### 5. Point links at the new addresses (code and data)

- **rhino-access:** `INVITE_APP_URL` becomes `https://code.app.rhinoautoglass.mx`.
  - The invitee chooses a password on Code and is then signed in to every app.
  - `getSiteUrl()` falls back to `VERCEL_PROJECT_PRODUCTION_URL`. Vercel sets that to the custom domain once it is the production domain (to verify after step 3). Otherwise set `NEXT_PUBLIC_SITE_URL`.
- **rhino-origin and rhino-stock:** `EXTERNAL_API_URL` moves to `https://code.app.rhinoautoglass.mx/api/products/search`.
- **`connected_apps.url`** for each app gets the new address, so the launcher cards open the new hosts. This is a data change: it goes through the SQL editor (user) unless the Connected Apps page can edit it.

### 6. Retire the old addresses

1. In each project's `vercel.json`, redirect the `vercel.app` host to the new address, keeping the path and query (Vercel's documented `has: host` redirect).
   - **Leave `/api/*` out of the redirect.** A browser's CORS preflight cannot follow a redirect, and Code's API sends `Access-Control-Allow-Origin: *`, so outside callers may exist.
   - Email links already sent (`/auth/callback?token_hash=…`) keep working through the redirect, because `token_hash` is not tied to a host.
2. After a week, remove the `vercel.app` callbacks from Supabase Redirect URLs.

### 7. Later and optional: one place to sign in and register

This is separate from the shared session and can ship later:

- **Signed-out redirect to the hub.** Child apps send signed-out users to `https://app.rhinoautoglass.mx/login?next=<absolute URL>`.
- **Hub returns users safely.** The hub returns to `next` only when its host is in the zone (a new `safeRedirectUrl` beside `safeRedirectPath`). The hub's proxy also sends an already signed-in user straight to `next`.
- **Child pages point at the hub.** Child `/login`, `/signup` and `/forgot-password` redirect to the hub's pages. `/auth/callback` and `/reset-password` stay in every app: invites need Code's.
- **Close public signup.** Set `SIGNUP_ENABLED = false` in the hub, making registration invite-only. Today self-signups get an account with no role.

## Risks and how they are covered

- **Two apps refreshing one session at once.** Supabase accepts a refresh token again within a 10-second reuse window, and also returns the active token when its parent is presented (Supabase docs). Test: keep two apps open across an access-token expiry (about 1 hour) and use both; neither should sign out.
- **Cookie size.** The session cookie (a few KB, chunked) is now sent to every app host. The size is the same as today, just to more hosts.
- **Wider exposure.** XSS in any one app in the zone exposes the session for all of them. That is the trade-off of single sign-on. All six apps are ours. Checked on every `main`: none loads GTM, PostHog or similar. Rhino Origin loads Vercel Analytics (`@vercel/analytics`), which is served from the app's own host. Adding any third-party script to an app in the zone later needs the same scrutiny as adding it to Rhino Access.
- **The set-password cookie** (written by the callback for `allowSetPassword`) stays host-only: the new password is chosen on the same host whose callback set it. No change.

## Verification (after step 4, on production)

1. Sign in at `app.rhinoautoglass.mx`. Each launcher card opens its app already signed in.
2. A bookmark to `code.app.rhinoautoglass.mx/...` in a new tab is signed in.
3. Sign out in Origin. Reloading the hub and Code shows the login page.
4. Invite a test address. Choose a password on Code. The hub shows the user signed in, and `/users` shows them as Active.
5. Forgot password from the hub. The email link works and the new password signs in everywhere.
6. Both `rhino-access.vercel.app` and a preview still sign in (host-only) until step 6.
7. In DevTools on `www.rhinoautoglass.mx`, no `sb-*` cookie is present.

## Order and owners

| Step | What | Who |
|---|---|---|
| 1 | auth-ui 0.8.0 release | Claude (PR); user merges, CI publishes |
| 2 | Six app PRs, verified on `vercel.app` | Claude (PRs); user merges |
| 3 | Vercel domains and Cloudflare records | User |
| 4 | Supabase Redirect URLs and Site URL | User |
| 5 | `INVITE_APP_URL`, `EXTERNAL_API_URL` PRs; `connected_apps.url` | Claude (PRs); user (SQL) |
| 6 | `vercel.app` redirects; later, remove old Redirect URLs | Claude (PRs); user |
| 7 | Central sign-in and closing signup (optional) | Claude (PRs), after approval |

## Left to the builder

- Exact test layout in auth-ui (follow `src/server/proxy.test.ts`).
- The `vercel.json` redirect wording per project.
- Whether `connected_apps.url` can be edited from `/apps` or needs SQL.
