/**
 * A user's account status, derived from Supabase auth fields. Pure, so it can
 * run on the server (API routes) and be checked by reading.
 *
 * Precedence:
 * 1. banned_until set                     → 'deactivated'
 * 2. invited_at set, email not confirmed  → 'invited' (invite link unused)
 * 3. email not confirmed                  → 'unconfirmed' (self-signup that
 *                                           never confirmed)
 * 4. otherwise                            → 'active'
 *
 * An invitee becomes 'active' once email_confirmed_at is set: opening the
 * invite link (verifyOtp type=invite in /auth/callback) sets it, and so does
 * the admin set-password route, which passes email_confirm: true.
 *
 * Deactivation is any banned_until, matching the existing is_banned flag.
 */
// A pending removal takes precedence over the Auth-derived status in admin responses.
export type UserStatus = 'removing' | 'deactivated' | 'invited' | 'unconfirmed' | 'active';

export interface UserStatusFields {
  banned_until?: string | null;
  invited_at?: string | null;
  email_confirmed_at?: string | null;
}

export function getUserStatus({
  banned_until,
  invited_at,
  email_confirmed_at,
}: UserStatusFields): UserStatus {
  if (banned_until) return 'deactivated';
  if (!email_confirmed_at) return invited_at ? 'invited' : 'unconfirmed';
  return 'active';
}
