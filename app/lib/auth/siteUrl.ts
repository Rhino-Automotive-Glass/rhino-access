/**
 * Absolute base URL of this app (Rhino Access). Admin invites used it until
 * they moved to Rhino Code (see INVITE_APP_URL below).
 *
 * Order:
 * 1. NEXT_PUBLIC_SITE_URL, when set.
 * 2. VERCEL_PROJECT_PRODUCTION_URL, the production domain, which Vercel sets
 *    at runtime on every deployment, previews included. The link must match
 *    the Auth "Redirect URLs" allowlist, which lists only the production
 *    callback; any other origin is replaced by the shared Site URL, which
 *    belongs to another Rhino app.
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
 * Where admin invites land: for now, Rhino Code. Invitees accept the invite,
 * choose their password and start in Rhino Code, signed in there. Only the
 * invite uses this; signup and forgot-password still return to this app.
 *
 * It must be an app whose /auth/callback is auth-ui's handler (Rhino Code is,
 * on 0.7.3: it sends type=invite to its /reset-password, then to its home),
 * and that callback must be in the Auth "Redirect URLs" allowlist (it is). An
 * unlisted URL is silently replaced by the shared Site URL, which breaks the
 * invite link.
 *
 * To land invitees in Rhino Access again, return `${getSiteUrl()}/auth/callback`.
 */
export const INVITE_APP_URL = 'https://rhino-product-code-description.vercel.app';

export function getInviteRedirectUrl(): string {
  return `${INVITE_APP_URL}/auth/callback`;
}
