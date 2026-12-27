import { InstallationError, type Installation } from '../installation';

/**
 * INVITE_APP_URL, checked against the installation: where admin invitations
 * land instead of this Access. Unset (every new installation): null, so
 * invitations land on this Access's own /auth/callback.
 *
 * Set, it must be exactly the origin of an enabled app of the same
 * installation that runs auth-ui's callback: Stock in a customer installation
 * that has it; for Rhino, one of its apps (Rhino sets Rhino Code). A path,
 * query or fragment would corrupt the email link (the templates append
 * `?token_hash=…`). Anything else throws before any email is sent; the build
 * runs the same check (next.config.ts).
 *
 * Imported by next.config.ts, so it uses relative imports only.
 */
export function resolveInviteTarget(installation: Pick<Installation, 'apps' | 'inviteApps'>, configured: string | undefined): string | null {
  const value = configured?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InstallationError('INVITE_APP_URL', 'must be an absolute URL');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username || url.password
    || /[?#]/.test(value)) {
    throw new InstallationError('INVITE_APP_URL', 'must be an origin, with no path, query or fragment');
  }
  const trusted = installation.inviteApps.some((key) => installation.apps[key] === url.origin);
  if (!trusted) {
    throw new InstallationError('INVITE_APP_URL', 'must be the address of an enabled app of this installation that receives invitations');
  }
  return url.origin;
}
