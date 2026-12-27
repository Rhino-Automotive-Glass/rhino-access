import type { NextConfig } from "next";
import { installationRedirects, resolveInstallation } from "./app/lib/installation";
import { resolveInviteTarget } from "./app/lib/auth/inviteTarget";

// The installation is validated before anything is built or served: missing,
// invalid or conflicting settings (customer, origins, cookie mode, project,
// branding, invitation target) fail `next build`, `next dev` and `next start`
// here, with the variable's name and never its value. Next.js inlines the
// NEXT_PUBLIC_ values into the browser bundles at build time, so every
// environment needs its own build with its own values.
const installation = resolveInstallation({
  NEXT_PUBLIC_CUSTOMER_ID: process.env.NEXT_PUBLIC_CUSTOMER_ID,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_ACCESS_URL: process.env.NEXT_PUBLIC_ACCESS_URL,
  NEXT_PUBLIC_STOCK_URL: process.env.NEXT_PUBLIC_STOCK_URL,
  NEXT_PUBLIC_AUTH_COOKIE_MODE: process.env.NEXT_PUBLIC_AUTH_COOKIE_MODE,
  NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: process.env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  NEXT_PUBLIC_BRAND_PROFILE: process.env.NEXT_PUBLIC_BRAND_PROFILE,
  NEXT_PUBLIC_BRAND_NAME: process.env.NEXT_PUBLIC_BRAND_NAME,
  NEXT_PUBLIC_BRAND_ORGANIZATION: process.env.NEXT_PUBLIC_BRAND_ORGANIZATION,
  NEXT_PUBLIC_BRAND_LOGO: process.env.NEXT_PUBLIC_BRAND_LOGO,
  NEXT_PUBLIC_BRAND_AUTH_BACKGROUND: process.env.NEXT_PUBLIC_BRAND_AUTH_BACKGROUND,
});
// Server-only, read at runtime too; checked here so a bad value never ships.
resolveInviteTarget(installation, process.env.INVITE_APP_URL);

// Exactly the https images the branding names.
const brandImages = [installation.branding.logo, installation.branding.authBackground]
  .filter((src): src is string => !!src && src.startsWith("https://"))
  .map((src) => new URL(src))
  .map((url) => ({ protocol: "https" as const, hostname: url.hostname, pathname: url.pathname }));

const nextConfig: NextConfig = {
  images: { remotePatterns: brandImages },
  // Rhino only: the old rhino-access.vercel.app address sends every page to
  // the same path on app.rhinoautoglass.mx, in the shared zone where one
  // sign-in covers every Rhino app. /api/* stays served there: a CORS preflight
  // cannot follow a redirect. Temporary (307), so browsers don't cache it for
  // good. No other installation gets this redirect.
  async redirects() {
    return installationRedirects(installation);
  },
};

export default nextConfig;
