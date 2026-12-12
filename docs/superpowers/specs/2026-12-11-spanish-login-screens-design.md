# Spanish login screens, owned by auth-ui: design

Date: 2026-12-11. Status: draft, awaiting approval.

## Intent

Every Rhino app should show the same login screen, in Spanish. Today
`@rhino-automotive-glass/auth-ui` (0.8.0) supplies only the forms, with English
labels, and each app writes its own headings, links and notices around them.
The result:

- Origin and Stock mix languages on one screen: Spanish heading and links
  ("Bienvenido", "¿Olvidaste tu contraseña?") around an English form ("Email",
  "Password", "Sign in").
- Wording differs from app to app (Catalog: "Sign in to manage your products";
  Access: "Sign in to your account").
- Supabase's own error text ("Invalid login credentials") is shown raw, in English.

The user decided: Spanish everywhere, only for the login screens for now, and
auth-ui owns everything on them. Each screen keeps its app's name and tagline.

## Goals

- `/login`, `/forgot-password` and `/reset-password` look identical in all six
  apps (Access, Origin, Code, Plan, Catalog, Stock). Only the app name and
  tagline above the card differ.
- Every string on those screens comes from auth-ui, in Spanish: headings,
  labels, buttons, links, notices, success and error messages.
- Supabase errors appear in Spanish.

## Non-goals

- Translating dashboards or anything after sign-in.
- A language switch or an English option. Spanish only until someone needs more.
- The Supabase email templates (invite, recovery). They are shared by all six
  apps and edited in the Supabase dashboard; translating them is a separate step
  for the user.
- Any change to auth behaviour: routes, `/auth/callback`, the proxy and the
  shared session cookie stay exactly as they are.

## Anti-goals

- An app keeping its own copy of any login-screen text. That is how the screens
  drifted.
- Raw English text from Supabase reaching the screen.

## Approaches

| Approach | Trade-off | Outcome |
|---|---|---|
| **A. auth-ui exports complete screens** | Package grows by four small components; apps lose all control of the text, which is the point | **Chosen** |
| B. Translate the forms; apps copy page templates for headings and links | Smallest package change, but copies drift again: today's model, and how Origin and Stock ended up mixed | Rejected |
| C. One catch-all route per app that renders the screen matching the URL | One file per app instead of three, but a catch-all under `(auth)` also captures unknown URLs and conflicts with the proxy's route classes | Rejected |

## Design

### 1. Screens exported by auth-ui 0.9.0

New client components, exported from the main entry:

| Component | Props | Renders |
|---|---|---|
| `LoginScreen` | `supabase`, `redirectTo` (default `"/"`), `signupEnabled` (default `false`), `captcha?` | heading, `AuthCallbackError`, `LoginForm`, forgot-password link, then either the signup link or the invitation notice |
| `ForgotPasswordScreen` | `supabase`, `captcha?` | heading and intro, `ForgotPasswordForm`, link back to `/login` |
| `ResetPasswordScreen` | `supabase`, `minLength` (default `MIN_PASSWORD_LENGTH`), `onSuccess?` (default: full-page navigation to `/`) | heading, `UpdatePasswordForm`, links to `/forgot-password` and `/login` |
| `SignupScreen` | `supabase`, `minLength` (default `MIN_PASSWORD_LENGTH`), `captcha?` | for when signup reopens; apps keep `if (!SIGNUP_ENABLED) notFound()` in front of it |

- They are named `...Screen` so they don't collide with the apps' own
  `LoginPage` default exports.
- Links use `next/link`; `next` is already a peer dependency.
- The forms stay exported and keep their props. Apps render the screens, not the
  forms, except `ChangePasswordForm` (section 4).

Each app's page file becomes one line of content, for example
`app/(auth)/login/page.tsx`:

```tsx
'use client'
import { LoginScreen } from '@rhino-automotive-glass/auth-ui'
import { createClient } from '@/app/lib/supabase/client'
import { SIGNUP_ENABLED } from '@/app/lib/auth/constants'

export default function LoginPage() {
  return <LoginScreen supabase={createClient()} signupEnabled={SIGNUP_ENABLED} />
}
```

### 2. Spanish text, in one module

- All user-visible strings move into one module, `src/lib/strings.ts`, Spanish
  only. Components, `messages.ts` and `callback-errors.ts` read from it.
- Tone: informal "tú", Mexican Spanish, matching what Origin and Stock already
  use.
- Key copy, for the user to check while reading:

| Where | Spanish |
|---|---|
| Login heading / intro | Bienvenido / Inicia sesión para continuar |
| Fields | Correo electrónico (placeholder `tu@ejemplo.com`) · Contraseña |
| Login button | Iniciar sesión / Iniciando sesión… |
| Links | ¿Olvidaste tu contraseña? · Volver a iniciar sesión · Solicitar un enlace nuevo |
| Invitation notice | El acceso es por invitación. Pide a un administrador que te invite. |
| Forgot heading / intro | Restablece tu contraseña / Te enviaremos un enlace por correo para elegir una nueva |
| Forgot button | Enviar enlace / Enviando enlace… |
| Reset heading | Elige una nueva contraseña |
| Reset fields / button | Nueva contraseña · Confirma la nueva contraseña / Actualizar contraseña |
| `link_invalid` | Ese enlace no es válido o ya expiró. Solicita uno nuevo y usa el correo más reciente. |
| `link_incomplete` | Ese enlace está incompleto. Abre el enlace más reciente de tu correo. |
| Wrong credentials | Correo o contraseña incorrectos. |
| Email not confirmed | Confirma tu correo antes de iniciar sesión. Usa el enlace del correo de confirmación. |
| Unexpected failure | Algo salió mal. Revisa tu conexión e intenta de nuevo. |
| Password checks | Las contraseñas no coinciden. · La contraseña debe tener al menos {n} caracteres. |

The builder translates the remaining strings (loading labels, success notices,
resend confirmation, change password) in the same tone, keeping each message's
meaning. The forgot-password success notice must stay neutral about whether the
address has an account.

### 3. Supabase errors translated by code

- Forms stop showing `authError.message`. They map `authError.code`
  (supabase-js `AuthError.code`) to a Spanish message.
- The table covers at least: `invalid_credentials`, `email_not_confirmed`,
  `over_email_send_rate_limit`, `over_request_rate_limit`, `weak_password`,
  `same_password`, `user_already_exists`, `email_exists`, `signup_disabled`,
  `email_address_invalid`, `validation_failed`, `session_not_found`,
  `reauthentication_needed` and `captcha_failed`. The builder completes it from
  the codes each form can actually receive.
- Unknown codes get a generic Spanish message, never the English original.

### 4. Layout and change password

- `AuthLayout` keeps its props (`title`, `subtitle`, `backgroundImage`) and adds
  `lang="es"` to its root element. Screen readers then read the screens as
  Spanish even in apps whose `<html lang>` is `en` (Access, Code, Catalog).
- `ChangePasswordForm` becomes Spanish with the rest of the package, and sets
  `lang="es"` on its own root, since it renders inside dashboards rather than
  `AuthLayout`. Each app's
  change-password page keeps its own layout (the dashboards differ), but its
  heading and back link switch to Spanish ("Cambiar contraseña"), so the page
  isn't half-translated. *(Call made by the designer: see "Calls to check".)*

### 5. App name and tagline

Each app passes these to `AuthLayout` in `app/(auth)/layout.tsx` (or
`src/app/...`). Proposed values, for approval:

| App | Title | Tagline today | Tagline (Spanish) |
|---|---|---|---|
| Access | Rhino Access | User & Permission Management | Gestión de usuarios y permisos |
| Origin | Rhino Origin | Sistema de Formatos de Origen | *(unchanged)* |
| Code | Rhino Code | Automotive Glass Production Code Catalog | Catálogo de códigos de producción |
| Plan | Rhino Plan | Kanban Board | Tablero Kanban |
| Catalog | Rhino Catalog | Product catalog | Catálogo de productos |
| Stock | Rhino Stock | Sistema de Inventario | *(unchanged)* |

The table also goes into auth-ui's `SKILL.md` as the standard, so a new app
follows it.

## Constraints

- One version for all apps: auth-ui **0.9.0**, published from the package repo
  (a push to `main` with a version bump publishes it). All six apps upgrade in the
  same round, as they did for 0.8.0.
- Package work happens in a worktree of `~/dev/rhino-auth-ui`, never by switching
  its main checkout, which the skill reads. The package PR updates
  `skills/rhino-auth-ui/` (standard table, assets, common mistakes), and
  `check:skill` typechecks the assets.
- auth-ui's component tests assert English text (about 100 assertions across
  seven test files); they move to the Spanish strings. Rhino Code's Playwright
  suite has about 16 references to English auth text (button names, "invalid or
  has expired", the invitation notice) to update in Code's PR. No other app has
  tests that depend on these strings.
- The Supabase project is shared and live: nothing in this work changes its
  settings or templates.

## Rollout and verification

1. auth-ui PR: screens, strings module, error mapping, `lang="es"`, tests,
   README and skill. Merge publishes 0.9.0.
2. Six app PRs: upgrade to 0.9.0; page files become screen one-liners; layout
   tagline in Spanish; change-password page heading in Spanish; Code's Playwright
   tests updated. Each runs build and lint; Code also runs its Playwright CI.
3. After the deploys, signed-out checks on all six production addresses:
   identical Spanish screens, `link_invalid` / `link_incomplete` messages, and
   crafted `?error=` text not shown. These can be automated without a password.
4. Signed-in checks and the email flows stay user actions: a wrong password shows
   "Correo o contraseña incorrectos", reset and invite links still land on
   `/reset-password`.
5. Follow-up for the user: translate the shared invite and recovery email
   templates in the Supabase dashboard.

## Left to the builder

Component internals and markup, the complete error-code table, the remaining
translations within the tone above, test rewrites, and README wording.

## Calls to check

Choices the designer made, for the user to confirm while reading:

1. The six taglines (section 5).
2. The key Spanish copy and the informal "tú" (section 2).
3. Change-password pages get a Spanish heading even in English dashboards
   (section 4). The alternative leaves those pages half English.
4. Unknown Supabase errors show a generic Spanish message rather than the English
   original (section 3).
5. Spanish only, with no English option in the package (non-goals).
