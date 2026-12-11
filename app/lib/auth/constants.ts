// Public self-signup is closed (2026-12-10): every Rhino app is invite-only.
// /signup 404s and the login page shows an invitation notice instead of its
// link. The shared Supabase project's "Allow new users to sign up" is off as
// well, so the Auth API refuses sign-ups made without these pages. Admin
// invites (POST /api/admin/users/invite) still work. Accounts that signed up
// while it was open have no role (production removed on_auth_user_created)
// until an admin assigns one. Reopening needs that Supabase setting too.
export const SIGNUP_ENABLED = false

/**
 * Passed to SignupForm, UpdatePasswordForm and ChangePasswordForm. Defined in
 * ./passwordLimits (6, the same as the package default), which server code imports
 * directly. Route classes, callback error messages and safe redirects live in
 * the package, not here.
 */
export { MIN_PASSWORD_LENGTH } from './passwordLimits'
