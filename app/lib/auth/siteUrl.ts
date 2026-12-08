/**
 * Absolute base URL for links sent in emails (admin invites).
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
