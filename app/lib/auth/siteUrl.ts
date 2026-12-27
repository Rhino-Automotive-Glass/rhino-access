import { getAuthCallbackUrl } from '@rhino-automotive-glass/auth-ui/deployment';
import { getInstallation } from '@/app/lib/installation';
import { resolveInviteTarget } from './inviteTarget';

/**
 * Absolute base URL of this app.
 *
 * Deployment mode (every customer installation): the configured site,
 * NEXT_PUBLIC_SITE_URL, which the installation requires. Nothing is
 * inferred from the request or from Vercel's variables, so a preview never
 * borrows production's address: it needs its own settings and build.
 *
 * rhino-legacy (unchanged):
 * 1. NEXT_PUBLIC_SITE_URL, when set.
 * 2. VERCEL_PROJECT_PRODUCTION_URL, the production domain, which Vercel sets
 *    at runtime on every deployment, previews included. The link must match
 *    the Auth "Redirect URLs" allowlist, which lists only the production
 *    callback; any other origin is replaced by the project's Site URL.
 * 3. VERCEL_URL, the deployment-specific hostname, only if neither is set.
 * 4. http://localhost:3000 for local development.
 */
export function getSiteUrl(): string {
  const { deployment } = getInstallation();
  if (deployment) return deployment.siteOrigin;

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
 * This Access, unless INVITE_APP_URL names another enabled app of the same
 * installation (resolveInviteTarget). Rhino's deployment sends invitees to
 * Rhino Code. The callback must be in the project's Auth "Redirect URLs"
 * allowlist: an unlisted URL is silently replaced by the Site URL.
 *
 * Throws on a misconfigured target; the invite route then refuses before any
 * email is sent.
 */
export function getInviteAppUrl(): string {
  return resolveInviteTarget(getInstallation(), process.env.INVITE_APP_URL) ?? getSiteUrl();
}

/** The invitation's `redirectTo`: `<app>/auth/callback`, with no query of its own. */
export function getInviteRedirectUrl(): string {
  const installation = getInstallation();
  const target = resolveInviteTarget(installation, process.env.INVITE_APP_URL);
  if (installation.deployment) {
    // auth-ui builds it and refuses any origin outside the installation.
    return getAuthCallbackUrl(installation.deployment, target ? { origin: target } : undefined);
  }
  return `${target ?? getSiteUrl()}/auth/callback`;
}
