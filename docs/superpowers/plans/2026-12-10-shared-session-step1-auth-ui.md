# Shared session, step 1: auth-ui 0.8.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Release `@rhino-automotive-glass/auth-ui` 0.8.0. It scopes the Supabase session cookie to `app.rhinoautoglass.mx` on hosts in that zone, and leaves it host-only everywhere else.

**Architecture:**
- A pure helper, `getAuthCookieOptions(host)`, decides the cookie domain from the request host.
- The proxy passes the helper's result to `createServerClient` and to the cookie cleanup.
- Apps (step 2) pass the same helper's result to their own browser and server clients.
- Exported from both entry points, because the client entry is a `'use client'` module.

**Tech Stack:** TypeScript, `@supabase/ssr` 0.8+ (`cookieOptions: Partial<SerializeOptions>`), Next.js `NextRequest`, Vitest, Vite library build.

**Spec:** `docs/superpowers/specs/2026-12-10-shared-session-design.md` (rhino-access), section "Changes → 1".

## Global Constraints

- The zone is exactly `app.rhinoautoglass.mx`. A host matches when it equals the zone or ends in `.app.rhinoautoglass.mx`, compared case-insensitively, with the port and any trailing dot removed.
- Outside the zone the helper returns `{}`, so behaviour is byte-for-byte as in 0.7.4.
- Version `0.8.0`. It needs `@supabase/ssr` 0.8 or newer; no new dependencies.
- Repo workflow (README "Changing the package"):
  - Work in a worktree from `origin/main`.
  - Update `skills/rhino-auth-ui/` in the same PR.
  - Run all checks: `typecheck`, `test`, `build`, `check:dist`, `check:skill`, `npm pack --dry-run`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't merge: the user merges, and CI publishes on merge.

## Review Focus

- **Look-alike hosts** (`evil-app.rhinoautoglass.mx`, `app.rhinoautoglass.mx.evil.com`, `rhinoautoglass.mx`, `www.rhinoautoglass.mx`) must get `{}`. Owned by Task 1.
- **Odd host forms:** `Code.App.RhinoAutoGlass.MX`, `code.app.rhinoautoglass.mx:443` and `app.rhinoautoglass.mx.` must match. `[::1]:3000`, `''`, `null` and `undefined` must not throw and must get `{}`. Owned by Task 1.
- **Stale-session cleanup on a zone host** must send its deletion with the zone domain, or the browser keeps the cookie. Owned by Task 2.
- **The client entry** must still open with `'use client'`, and the server entry must still import no React after the new export. Owned by Task 3 (`check:dist`).
- **Existing proxy tests on `app.example.com`** must pass unchanged, which proves nothing changes outside the zone. Owned by Task 2.

---

### Task 1: `getAuthCookieOptions` helper

**Files:**
- Create: `src/lib/cookie-domain.ts`
- Test: `src/lib/cookie-domain.test.ts`

**Interfaces:**
- Produces:
  - `export const AUTH_COOKIE_DOMAIN = 'app.rhinoautoglass.mx'`
  - `export function getAuthCookieOptions(host: string | null | undefined): { domain?: string }`

- [ ] **Step 1: Write the failing test.** Use `it.each` over hosts.
  - These hosts give `{ domain: 'app.rhinoautoglass.mx' }`:
    - `app.rhinoautoglass.mx`
    - `code.app.rhinoautoglass.mx`
    - `Code.App.RhinoAutoGlass.MX`
    - `code.app.rhinoautoglass.mx:443`
    - `app.rhinoautoglass.mx.`
  - These give `{}`:
    - `rhino-access.vercel.app`
    - `localhost:3000`
    - `rhinoautoglass.mx`
    - `www.rhinoautoglass.mx`
    - `evil-app.rhinoautoglass.mx`
    - `app.rhinoautoglass.mx.evil.com`
    - `[::1]:3000`
    - `''`, `null` and `undefined`
  - Also assert that `AUTH_COOKIE_DOMAIN === 'app.rhinoautoglass.mx'`.
- [ ] **Step 2: Run the test.** `npx vitest run src/lib/cookie-domain.test.ts` should FAIL (module missing).
- [ ] **Step 3: Implement the helper.**
  - Normalize the host: lowercase it, drop a `:port` suffix only when the host is not bracketed IPv6, and drop one trailing `.`.
  - Then match the zone by equality or by `endsWith('.' + zone)`.
- [ ] **Step 4: Run the test.** It should PASS.

### Task 2: Proxy uses the helper

**Files:**
- Modify: `src/server/proxy.ts`. In `updateAuthSession`, pass `cookieOptions` to `createServerClient`. In `clearAuthCookies`, add the domain to the deletion options.
- Test: `src/server/proxy.test.ts`

**Interfaces:**
- Consumes: `getAuthCookieOptions` from Task 1.

- [ ] **Step 1: Write the failing tests.** Extend the `@supabase/ssr` mock to record the third argument's `cookieOptions` in `auth.cookieOptions`, then add:
  - **`scopes session cookies to the shared zone on a zone host`:** a request to `https://code.app.rhinoautoglass.mx/` gives `auth.cookieOptions` equal to `{ domain: 'app.rhinoautoglass.mx' }`.
  - **`keeps session cookies host-only outside the zone`:** a request to `https://app.example.com/` gives `auth.cookieOptions` equal to `{}`.
  - **`clears stale cookies with the zone domain on a zone host`:** the same setup as the existing "clears auth cookies" test, on `https://code.app.rhinoautoglass.mx/orders`.
    - The cleared cookies have the value `''`.
    - Each has `domain: 'app.rhinoautoglass.mx'` (read with `response.cookies.get(name)`).
  - The existing clearing test also asserts that the cleared cookie has no `domain`.
- [ ] **Step 2: Run the tests.** `npx vitest run src/server/proxy.test.ts` should FAIL on the three new assertions.
- [ ] **Step 3: Make the proxy changes.**
  - Compute `const cookieOptions = getAuthCookieOptions(request.nextUrl.hostname)` once in `updateAuthSession`.
  - Pass it to `createServerClient`.
  - Pass it to `clearAuthCookies`, which spreads it into `{ path: '/', maxAge: 0 }`.
- [ ] **Step 4: Run the tests.** `npm test` should be all green.

### Task 3: Exports, docs, version, checks

**Files:**
- Modify: `src/index.ts` and `src/server/index.ts`. Export `AUTH_COOKIE_DOMAIN` and `getAuthCookieOptions`.
- Modify: `scripts/check-dist.mjs`.
  - Add `getAuthCookieOptions` to `functions` of both entries.
  - Add `AUTH_COOKIE_DOMAIN` to `values` of both.
- Modify: `package.json` and `package-lock.json`. Set the version to `0.8.0`.
- Modify: `README.md`.
  - In "Supabase clients", show `cookieOptions: getAuthCookieOptions(...)` in the browser client (with the `typeof window` guard) and in the server client (`(await headers()).get('host')`).
  - Add a new "Shared session" section: the zone, host-only elsewhere, and that every app must ship this before the domains go live.
  - In "Proxy", one line saying the proxy applies the domain itself.
  - In "API", list the two new exports.
- Modify: `skills/rhino-auth-ui/SKILL.md`.
  - In Standard, the Package row becomes 0.8.0, and a new "Session cookie" row is added.
  - In Common mistakes, add: a client without `cookieOptions` leaves a host-only cookie that shadows the shared one on zone hosts.

- [ ] **Step 1: Make the edits above.**
- [ ] **Step 2: Run every check.** `npm run typecheck && npm test && npm run build && npm run check:dist && npm run check:skill && npm pack --dry-run` should all pass, and the pack should list `dist/` only.
- [ ] **Step 3: Commit.** Message: `feat(session): share the sign-in across apps under app.rhinoautoglass.mx (0.8.0)`.
- [ ] **Step 4: Push and open a PR.** Don't merge.
