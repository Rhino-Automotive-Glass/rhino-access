/**
 * Absolute base URL of this app. Admin invites land here unless
 * INVITE_APP_URL names another app (see getInviteAppUrl below).
 *
 * Order:
 * 1. NEXT_PUBLIC_SITE_URL, when set.
 * 2. VERCEL_PROJECT_PRODUCTION_URL, the production domain, which Vercel sets
 *    at runtime on every deployment, previews included. The link must match
 *    the Auth "Redirect URLs" allowlist, which lists only the production
 *    callback; any other origin is replaced by the project's Site URL.
 * 3. VERCEL_URL, the deployment-specific hostname, only if neither is set.
 * 4. http://localhost:3000 for local development.
 */
export function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');

  const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (productionHost) return `https://${productionHost.replace(/\/+$/, '')}`;

  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) return `https://${vercelUrl.replace(/\/+$/, '')}`;

  return 'http://localhost:3000';
}

/**
 * Where admin invites land: the app whose /auth/callback finishes the invite
 * (the invitee chooses a password on its /reset-password, then starts there).
 *
 * INVITE_APP_URL, when set, is that app's origin, e.g.
 * https://code.app.rhinoautoglass.mx (Rhino's deployment sends invitees to
 * Rhino Code). Unset, invites land in this app, which is what every other
 * installation wants: an installation must never inherit another one's
 * address. The app must run auth-ui's callback handler, and its callback must
 * be in the project's Auth "Redirect URLs" allowlist: an unlisted URL is
 * silently replaced by the Site URL, which breaks the link.
 *
 * Throws when INVITE_APP_URL is not a plain origin. The shared templates append
 * `?token_hash=...`, so a path, query or fragment would corrupt the link; the
 * invite route then refuses before any email is sent.
 */
export function getInviteAppUrl(): string {
  const configured = process.env.INVITE_APP_URL?.trim();
  if (!configured) return getSiteUrl();
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error('INVITE_APP_URL must be an absolute URL');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('INVITE_APP_URL must use https');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username || url.password
    || /[?#]/.test(configured)) {
    throw new Error('INVITE_APP_URL must be an origin, with no path, query or fragment');
  }
  return url.origin;
}

export function getInviteRedirectUrl(): string {
  return `${getInviteAppUrl()}/auth/callback`;
}
