// Public self-signup is temporarily open. Set to false to return to
// invite-only: /signup then 404s and the login page hides its link. Admin
// invites (POST /api/admin/users/invite) work either way. Self-signed-up
// accounts get no role — production removed on_auth_user_created — so they
// have no permissions until an admin assigns one.
export const SIGNUP_ENABLED = true

/**
 * Passed to SignupForm, UpdatePasswordForm and ChangePasswordForm (8, their
 * default). Imported by client pages; server code imports it from
 * '@rhino-automotive-glass/auth-ui/server' instead. Route classes, callback
 * error messages and safe redirects live in the package, not here.
 */
export { MIN_PASSWORD_LENGTH } from '@rhino-automotive-glass/auth-ui'
