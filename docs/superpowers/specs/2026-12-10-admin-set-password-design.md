# Admin sets a user's password — design

Date: 2026-12-10 · Size: small change

## Intent

Users who forget their password sometimes can't use the email reset (`/forgot-password`), or it is slower than asking an admin. An admin should be able to set a new password for them, tell them directly (chat, phone, in person), and the user later changes it on their own at `/account/password`. All four Rhino apps share one Supabase project, so the new password works everywhere.

## Goals

- On `/users/[id]`, an admin can set a new password for a user below their level.
- The user can sign in with it immediately, including invited users who never accepted their invite.
- The action is recorded in the audit log.

## Non-goals

- Forcing a password change at next sign-in (decided: not forced; it would need the shared `auth-ui` package and all four apps).
- Emailing the password, bulk resets, revoking the user's existing sessions.
- Changing your own password here (that is `/account/password`).

## Anti-goals

- A user with a `manage_users` override but below level 80 resetting anyone's password. RLS hides other users' roles from them, so the hierarchy check would see every target as level 0 and pass. That would allow account takeover.
- The password appearing in the audit log, server logs, or any API response.

## Approaches

- **A. Admin types it, with a Generate button — picked.** Lets the admin choose something easy to dictate, or generate a strong one.
- B. Server generates it and shows it once. Always strong, but no choice, hard to read out, and lost if the dialog closes before copying.
- Ruled out: sending a reset email. `/forgot-password` already does that; the point is handing it over without email.

## Design

**API — `PUT /api/admin/users/[userId]/password`** (new file `app/api/admin/users/[userId]/password/route.ts`)

- Guard: `requireMinLevel(request, 80)`, same as DELETE. Reject `userId === user.id` (403). `requireTargetUserBelowRequester(..., 'set the password of')`.
- Body validated by a new `setUserPasswordSchema` in `schemas.ts`: `password` string, min `MIN_PASSWORD_LENGTH` (imported from `@rhino-automotive-glass/auth-ui/server`), max 72 (Supabase's bcrypt limit).
- Look up the target with `adminClient.auth.admin.getUserById`; missing or `deleted_at` → 404.
- `adminClient.auth.admin.updateUserById(userId, { password, email_confirm: true })`. Errors from Supabase (e.g. the project's password strength policy) return 400 with Supabase's message.
- Audit, best effort like the invite route: `log_audit_event('password_set', 'user', userId, { set_by: user.id, email_was_confirmed: <bool> })`. A failed audit write is logged to the console, not returned as failure. Never include the password.
- Response: `{ success: true }`.

**UI — `/users/[id]`**

- "Set password" button in the header next to "Remove User", shown under the same condition as Remove (target below my level; the API enforces level 80).
- Modal (existing `Modal`): password input with Show toggle, Generate and Copy buttons, helper text "Tell the user directly. They can change it later under Account → Password.", Cancel / Set password. Client-side check of the minimum length before submit.
- Generate: 16 characters from `crypto.getRandomValues`, alphabet without look-alikes (no `0 O 1 l I`) so it can be read aloud. Generating also reveals the field so the admin sees what to share.
- On success: toast "Password set. Share it with <email> directly.", close the modal, clear the password from state. Clear it on cancel too.

**Docs:** add the route to the API table in `CLAUDE.md` and a short "Admin password reset" section after "User Deletion" describing the feature and why it needs the level-80 guard.

## Left to the builder

- Exact button styling and modal layout, following the existing page.
- Deactivated (banned) users: the button still shows; setting a password does not lift the ban. Builder's call whether to add a one-line note in the modal for that case.

## Verification

No test framework. `npm run lint` and `npm run build` pass; manual check on a dev server: set a password for a lower-level user, sign in with it, change it at `/account/password`; confirm 403 for self, for an equal/higher-level target, and for a sub-80 caller; confirm the audit entry has no password.
