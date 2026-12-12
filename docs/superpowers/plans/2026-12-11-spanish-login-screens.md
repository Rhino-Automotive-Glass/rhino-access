# Spanish Login Screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Rhino app shows the same Spanish login, forgot-password and reset-password screens, all rendered by `@rhino-automotive-glass/auth-ui` 0.9.0.

**Architecture:** auth-ui gains one Spanish strings module, a Supabase error-code translator, and four complete screen components (`LoginScreen`, `ForgotPasswordScreen`, `ResetPasswordScreen`, `SignupScreen`). Its existing forms switch to Spanish. Each app's auth page files shrink to one screen each, and its `AuthLayout` tagline moves to Spanish.

**Tech Stack:** React 18/19 client components, Next.js 14+ (`next/link`, `next/navigation`), Vitest + Testing Library (package), Playwright (Rhino Code), npm on GitHub Packages.

**Spec:** `docs/superpowers/specs/2026-12-11-spanish-login-screens-design.md` (rhino-access repo)

## Global Constraints

- One package version everywhere: `@rhino-automotive-glass/auth-ui` **0.9.0**. All six apps move from `^0.8.0` to `^0.9.0` in the same round.
- Spanish only, informal "tú", Mexican Spanish. No English option in the package.
- Unknown or missing Supabase error codes show a generic Spanish message, never the English original.
- No change to auth behaviour: routes, `/auth/callback`, the proxy, `getAuthCookieOptions`, `SIGNUP_ENABLED` (false everywhere) stay as they are.
- No change to the shared Supabase project: settings, templates, data.
- Package work happens in a worktree: `git -C ~/dev/rhino-auth-ui worktree add -b feat/spanish-login-screens ../rhino-auth-ui-spanish-screens origin/main`. Never switch the main checkout, which `~/.claude/skills/rhino-auth-ui` reads.
- Installing the package needs `export NPM_TOKEN=$(gh auth token)`.
- Merging any PR needs the user's explicit yes. A merge to auth-ui `main` with the bumped version publishes 0.9.0.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

### App table (used by Tasks 5 and 6)

| Repo (`~/dev/…`) | Auth pages dir | Browser client import | Constants import | Change-password page | Tagline |
|---|---|---|---|---|---|
| rhino-access | `app/(auth)` | `@/app/lib/supabase/client` | `@/app/lib/auth/constants` | `app/(dashboard)/account/password/page.tsx` | Gestión de usuarios y permisos |
| rhino-origin | `src/app/(auth)` | `@/app/lib/supabase/client` | `@/app/lib/auth/constants` | `src/app/account/password/page.tsx` | Sistema de Formatos de Origen |
| rhino-product-code-description | `app/(auth)` | `@/app/lib/supabase/client` | `@/app/lib/auth/constants` | `app/(dashboard)/account/password/page.tsx` | Catálogo de códigos de producción |
| rhino-plan | `src/app/(auth)` | `@/lib/supabase/client` | `@/lib/auth/constants` | `src/app/account/password/page.tsx` | Tablero Kanban |
| rhino-catalog | `src/app/(auth)` | `@/lib/supabase-browser` | `@/lib/auth/constants` | `src/app/admin/account/password/page.tsx` | Catálogo de productos |
| rhino-stock | `src/app/(auth)` | `@/app/lib/supabase/client` | `@/app/lib/auth/constants` | `src/app/account/password/page.tsx` | Sistema de Inventario |

## Review Focus

1. **An error with no code, or a code outside the table** (offline: `AuthRetryableFetchError`; a new Supabase code) must show the generic Spanish message. Pinned in Task 1 (`authErrorMessage` tests).
2. **A crafted `/login?error=<any text>`** must show the fixed Spanish `link_invalid` message and never the text. Pinned in Task 3 (`LoginScreen` test).
3. **Opening `/reset-password` without a recovery session** (reused or expired link) must show the Spanish invalid-link notice with the "Solicitar un enlace nuevo" link still visible. Pinned in Task 3 (`ResetPasswordScreen` test).
4. **`signupEnabled` false** must leave no link to `/signup` on the login screen, and true must show one. Pinned in Task 3 (`LoginScreen` tests).
5. **Apps whose `<html lang>` is `en`** must still expose the screens and the change-password form as Spanish (`lang="es"`). Pinned in Task 2 (`ChangePasswordForm`) and Task 3 (`AuthLayout`).

---

### Task 1: Spanish strings and the Supabase error translator (auth-ui)

**Files:**
- Create: `src/lib/strings.ts`, `src/lib/auth-errors.ts`, `src/lib/auth-errors.test.ts`
- Modify: `src/lib/messages.ts`, `src/lib/callback-errors.ts`, `src/lib/captcha.ts`
- Test: `src/lib/auth-errors.test.ts`, `src/components/AuthCallbackError.test.tsx`

**Interfaces:**
- Produces: `STRINGS` (a nested `as const` object in `strings.ts`; every user-visible string in the package lives here, grouped by screen or form: `fields`, `login`, `signup`, `forgot`, `reset`, `change`, `resend`, `callback`, `errors`).
- Produces: `authErrorMessage(error: { code?: string; name?: string } | null | undefined): string` in `auth-errors.ts`.
- Produces: unchanged export names `AUTH_CALLBACK_ERRORS`, `authCallbackErrorMessage`, `UNEXPECTED_ERROR_MESSAGE`, `PASSWORDS_DO_NOT_MATCH`, `passwordTooShort`, `validateNewPassword`, `CAPTCHA_REQUIRED_MESSAGE`, now returning Spanish.

- [ ] **Step 1: Write the failing tests**

`src/lib/auth-errors.test.ts`, with these cases:
- `invalid_credentials` → `'Correo o contraseña incorrectos.'`
- `email_not_confirmed` → `'Confirma tu correo antes de iniciar sesión. Usa el enlace del correo de confirmación.'`
- `{ code: 'some_future_code' }`, `{}` and `null` → `'No se pudo completar la solicitud. Intenta de nuevo.'`
- `{ name: 'AuthRetryableFetchError' }` → `UNEXPECTED_ERROR_MESSAGE` (`'Algo salió mal. Revisa tu conexión e intenta de nuevo.'`)
- One case per remaining code in the spec table (`over_email_send_rate_limit`, `over_request_rate_limit`, `weak_password`, `same_password`, `user_already_exists`, `email_exists`, `signup_disabled`, `email_address_invalid`, `validation_failed`, `session_not_found`, `reauthentication_needed`, `captcha_failed`) → a non-generic Spanish message.

In `src/components/AuthCallbackError.test.tsx`, change the expected texts to:
- `link_invalid` and unknown codes → `'Ese enlace no es válido o ya expiró. Solicita uno nuevo y usa el correo más reciente.'`
- `link_incomplete` → `'Ese enlace está incompleto. Abre el enlace más reciente de tu correo.'`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/lib/auth-errors.test.ts src/components/AuthCallbackError.test.tsx`
Expected: FAIL (module `./auth-errors` not found; English text found instead of Spanish).

- [ ] **Step 3: Implement `strings.ts` and `authErrorMessage`, and point `messages.ts`, `callback-errors.ts` and `captcha.ts` at `STRINGS`**

Use the spec's key-copy table verbatim. The generic message for unknown codes is `'No se pudo completar la solicitud. Intenta de nuevo.'`. Translate the rest (loading labels, success notices, resend, change password, captcha) in the same tone, keeping meaning. The forgot-password success text must not reveal whether the address has an account. `authErrorMessage` handles `AuthRetryableFetchError` as the generic connection message (`UNEXPECTED_ERROR_MESSAGE`). Get each code's message from a table keyed by code.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib src/components/AuthCallbackError.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib src/components/AuthCallbackError.test.tsx
git commit -m "feat(i18n): Spanish strings and Supabase error translation"
```

### Task 2: Translate the forms (auth-ui)

**Files:**
- Modify: `src/components/LoginForm.tsx`, `SignupForm.tsx`, `ForgotPasswordForm.tsx`, `UpdatePasswordForm.tsx`, `ChangePasswordForm.tsx`, `ResendConfirmation.tsx`, `ui.tsx`
- Test: the matching `*.test.tsx` files (LoginForm, SignupForm, ForgotPasswordForm, UpdatePasswordForm, ChangePasswordForm, ui)

**Interfaces:**
- Consumes: `STRINGS`, `authErrorMessage` (Task 1).
- Produces: unchanged component names and props. Labels, buttons and messages are now Spanish. Field `id`s stay the same (`login-email`, `login-password`, `forgot-email`, `new-password`, `confirm-new-password`, `change-current-password`, …): apps' tests select them.

- [ ] **Step 1: Rewrite the test expectations in Spanish**

In every listed test file, replace English labels, button names and messages with the Spanish ones from `STRINGS`. Write them as literals in the tests, so an accidental string change fails a test. Examples: `getByLabelText('Correo electrónico')`, `getByLabelText('Contraseña')`, `getByRole('button', { name: 'Iniciar sesión' })`, `'Enviar enlace'`, `'Actualizar contraseña'`.

Change the tests that feed `{ message: 'Invalid login credentials' }` to feed `{ code: 'invalid_credentials', message: 'Invalid login credentials' }`. Assert `'Correo o contraseña incorrectos.'` is shown and `'Invalid login credentials'` is not.

Add to `ChangePasswordForm.test.tsx`: the rendered form's root element has `lang="es"`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/components`
Expected: FAIL on the Spanish labels, buttons and messages.

- [ ] **Step 3: Replace every literal in the listed components with `STRINGS` values, and every `setError(authError.message)` with `setError(authErrorMessage(authError))`**

`ChangePasswordForm` keeps its existing `invalid_credentials` and session-expired handling, now with Spanish text. Its root element gets `lang="es"`.

- [ ] **Step 4: Run the full suite**

Run: `npm test && npm run typecheck`
Expected: PASS, and `git grep -nE "'(Sign in|Email|Password|Send reset link|Update password|Change password)'" src` finds nothing.

- [ ] **Step 5: Commit**

```bash
git add src/components
git commit -m "feat(i18n): forms in Spanish; Supabase errors translated by code"
```

### Task 3: Screens and `lang="es"` layout (auth-ui)

**Files:**
- Create: `src/components/LoginScreen.tsx`, `ForgotPasswordScreen.tsx`, `ResetPasswordScreen.tsx`, `SignupScreen.tsx`, and a `*.test.tsx` beside each
- Modify: `src/components/AuthLayout.tsx`, `src/components/AuthLayout.test.tsx`, `src/index.ts`, `scripts/check-dist.mjs`

**Interfaces:**
- Consumes: forms (Task 2), `AuthCallbackError`, `STRINGS`, `MIN_PASSWORD_LENGTH`, `navigateTo` (`src/lib/navigation.ts`), `CaptchaConfig` (`src/types.ts`).
- Produces (main entry), each a `'use client'` component:
  - `LoginScreen(props: LoginScreenProps)` with `{ supabase: SupabaseClient; redirectTo?: string /* "/" */; signupEnabled?: boolean /* false */; captcha?: CaptchaConfig }`
  - `ForgotPasswordScreen(props: ForgotPasswordScreenProps)` with `{ supabase; captcha? }`
  - `ResetPasswordScreen(props: ResetPasswordScreenProps)` with `{ supabase; minLength?: number /* MIN_PASSWORD_LENGTH */; onSuccess?: () => void /* navigateTo('/') */ }`
  - `SignupScreen(props: SignupScreenProps)` with `{ supabase; minLength?; captcha? }`
  - Types `LoginScreenProps`, `ForgotPasswordScreenProps`, `ResetPasswordScreenProps`, `SignupScreenProps`.
- Each screen renders its heading (`h2`), intro where the spec has one, the form with `className="max-w-none"`, and its links (`next/link`), as listed in spec section 1.

- [ ] **Step 1: Write the failing tests**

Mock `next/navigation` (`useSearchParams`) the way `AuthCallbackError.test.tsx` does, and `../lib/navigation` the way `LoginForm.test.tsx` does.
- `LoginScreen.test.tsx`:
  - heading `'Bienvenido'`
  - link `'¿Olvidaste tu contraseña?'` → `href="/forgot-password"`
  - with the default `signupEnabled`, `'El acceso es por invitación. Pide a un administrador que te invite.'` shows and no link has `href="/signup"`
  - with `signupEnabled`, a link with `href="/signup"` shows and the invitation notice doesn't
  - with `?error=Call 555-0100`, the `link_invalid` Spanish message shows and `'555-0100'` doesn't
- `ForgotPasswordScreen.test.tsx`:
  - heading `'Restablece tu contraseña'`
  - button `'Enviar enlace'`
  - link `'Volver a iniciar sesión'` → `/login`
- `ResetPasswordScreen.test.tsx`:
  - heading `'Elige una nueva contraseña'`
  - with `getSession` resolving no session, the invalid-link notice is Spanish, and links `'Solicitar un enlace nuevo'` → `/forgot-password` and `'Volver a iniciar sesión'` → `/login` are visible
  - after a successful update without `onSuccess`, `navigateTo` is called with `'/'`
- `SignupScreen.test.tsx`:
  - button `'Crear cuenta'`
  - a link back to `/login`
- `AuthLayout.test.tsx`: the outer element has `lang="es"`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/components`
Expected: FAIL (screen modules missing; no `lang` attribute).

- [ ] **Step 3: Implement the four screens and add `lang="es"` to `AuthLayout`'s root; export the screens and their prop types from `src/index.ts`; add the four names to the main entry's expected exports in `scripts/check-dist.mjs`**

- [ ] **Step 4: Run all package checks**

Run: `npm run typecheck && npm test && npm run build && npm run check:dist`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src scripts/check-dist.mjs
git commit -m "feat: LoginScreen, ForgotPasswordScreen, ResetPasswordScreen, SignupScreen"
```

### Task 4: Docs, skill, version 0.9.0, release (auth-ui)

**Files:**
- Modify: `package.json` (version `0.9.0`), `README.md`, `skills/rhino-auth-ui/SKILL.md`
- Modify: `skills/rhino-auth-ui/assets/app/(auth)/login/page.tsx`, `forgot-password/page.tsx`, `reset-password/page.tsx`, `signup/page.tsx`, `layout.tsx`, `assets/app/account/password/page.tsx`

**Interfaces:**
- Consumes: screen exports (Task 3).
- Produces: assets that apps copy. Each auth page renders one screen (spec section 1 shows the login example). `signup/page.tsx` keeps `if (!SIGNUP_ENABLED) notFound()` before `<SignupScreen …/>`. `layout.tsx` uses a Spanish tagline. The account page heading reads `'Cambiar contraseña'`.

- [ ] **Step 1: Update the assets as above, and run the skill check**

Run: `npm run check:skill`
Expected: PASS (assets typecheck against the built package).

- [ ] **Step 2: Update `README.md` and `SKILL.md`**
  - Screens section; the strings are Spanish-only; errors are translated by code.
  - Standard table: Package row "0.9.0 or newer"; Pages row: render the screens, never forms plus app text; new row "Language: Spanish, from the package".
  - The app table's six taglines as the standard.
  - The E2E selector list now gives the Spanish button names.
  - New common mistake: "app text around a form".

- [ ] **Step 3: Bump `package.json` to `0.9.0` and run everything**

Run: `npm run typecheck && npm test && npm run build && npm run check:dist && npm run check:skill`
Expected: all PASS.

- [ ] **Step 4: Commit, push, open the PR, wait for CI**

```bash
git add -A && git commit -m "docs: screens and Spanish in README and skill; v0.9.0"
git push -u origin feat/spanish-login-screens
gh pr create --title "feat: Spanish login screens (v0.9.0)" --body-file <body>
gh pr checks --watch
```
Expected: all checks pass.

- [ ] **Step 5: Ask the user to approve the merge; after the yes, merge and confirm the release**

```bash
gh pr merge --merge --delete-branch
npm view @rhino-automotive-glass/auth-ui version   # expect 0.9.0 once the publish workflow ends
git -C ~/dev/rhino-auth-ui pull --ff-only && git -C ~/dev/rhino-auth-ui worktree remove ../rhino-auth-ui-spanish-screens
```

### Task 5: Upgrade the six apps (one branch and PR per app)

**Files (per app, paths from the App table):**
- Modify: `package.json`, `package-lock.json` (auth-ui `^0.9.0`)
- Modify: `<auth dir>/login/page.tsx`, `forgot-password/page.tsx`, `reset-password/page.tsx`, `signup/page.tsx`, `layout.tsx`
- Modify: the change-password page (heading `'Cambiar contraseña'`; its back link in Spanish)
- Rhino Code only, modify: `tests/login.spec.ts`, `tests/auth-callback.spec.ts`, `tests/auth.setup.ts`, `tests/account-password.spec.ts`, `tests/pending-approval.spec.ts`

**Interfaces:**
- Consumes: auth-ui 0.9.0 screens; each app's browser client and `SIGNUP_ENABLED` from the App table imports.

- [ ] **Step 1: Per app, create a worktree branch `feat/spanish-login-screens` from `origin/main`, then `NPM_TOKEN=$(gh auth token) npm install @rhino-automotive-glass/auth-ui@^0.9.0`**

- [ ] **Step 2: Replace each auth page body with its screen**
  - Login: `<LoginScreen supabase={createClient()} signupEnabled={SIGNUP_ENABLED} />`
  - Forgot password: `<ForgotPasswordScreen supabase={createClient()} />`
  - Reset password: `<ResetPasswordScreen supabase={createClient()} />`; drop the app's `router.replace('/')`, since the screen's default navigation goes to `/`
  - Signup: keep `notFound()` before `<SignupScreen supabase={createClient()} />`

  Then set the tagline in `layout.tsx` from the App table, and translate the change-password page heading and back link.

- [ ] **Step 3 (Rhino Code only): Update the Playwright tests to the Spanish text**
  - Buttons: `'Iniciar sesión'`, `'Enviar enlace'`, `'Cambiar contraseña'`, …
  - Wrong password: `/correo o contraseña incorrectos/i`
  - Callback: `/no es válido o ya expiró/i`
  - Invitation: `/el acceso es por invitación/i`

  Field `id` selectors stay as they are.

- [ ] **Step 4: Verify locally**

Run: `npx eslint <changed files> && npm run build`, then `npx next start -p <port>` with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` taken from rhino-access's `.env.local` without printing them.

Expected:
- `/login` HTML contains `Bienvenido`, `Iniciar sesión` and `El acceso es por invitación`, and none of `Sign in`, `Email` or `Password`
- `/forgot-password` contains `Restablece tu contraseña`
- `/signup` returns 404

- [ ] **Step 5: Commit, push, open the PR, wait for checks (Code also runs Playwright)**

```bash
git add -A && git commit -m "feat(auth): Spanish login screens from auth-ui 0.9.0"
git push -u origin feat/spanish-login-screens && gh pr create … && gh pr checks --watch
```
Expected: Vercel (and Code's `test`) pass.

- [ ] **Step 6: After the user approves, merge each PR with `--delete-branch`, remove the worktrees, and wait for each production deployment to report `success`**

### Task 6: Verify in production

**Files:** none.

- [ ] **Step 1: Signed-out checks on all six `*.app.rhinoautoglass.mx` hosts**

With curl for the server HTML and Chrome for the browser-rendered messages:
- `/login`: shows `Bienvenido`, `Iniciar sesión` and `El acceso es por invitación`, plus the app's title and tagline from the App table, and no English.
- `/login?error=link_invalid`: shows `Ese enlace no es válido o ya expiró…`.
- `/login?error=link_incomplete`: shows `Ese enlace está incompleto…`.
- `/login?error=Call%20555-0100`: shows the `link_invalid` message and never `555-0100`.
- `/forgot-password` and `/reset-password` (signed out): Spanish headings.
- `/signup`: 404.

Expected: every check passes on every host.

- [ ] **Step 2: Report to the user, and list the user actions**
  - Signed in with a wrong password, the screen shows "Correo o contraseña incorrectos." A wrong password is the user's to type.
  - A reset email still lands on `/reset-password`.
  - The change-password page works.
  - Translate the shared invite and recovery email templates in the Supabase dashboard.
