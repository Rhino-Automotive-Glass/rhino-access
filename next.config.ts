import type { NextConfig } from "next";
import { resolveBranding } from "./app/lib/branding";

// Validates the branding variables at build time (a bad value fails the
// build), and allows exactly the https images they name.
const brand = resolveBranding({
  profile: process.env.NEXT_PUBLIC_BRAND_PROFILE,
  name: process.env.NEXT_PUBLIC_BRAND_NAME,
  organization: process.env.NEXT_PUBLIC_BRAND_ORGANIZATION,
  logo: process.env.NEXT_PUBLIC_BRAND_LOGO,
  authBackground: process.env.NEXT_PUBLIC_BRAND_AUTH_BACKGROUND,
});
const brandImages = [brand.logo, brand.authBackground]
  .filter((src): src is string => !!src && src.startsWith("https://"))
  .map((src) => new URL(src))
  .map((url) => ({ protocol: "https" as const, hostname: url.hostname, pathname: url.pathname }));

const nextConfig: NextConfig = {
  images: { remotePatterns: brandImages },
  // The old rhino-access.vercel.app address sends every page to the same path on
  // app.rhinoautoglass.mx, in the shared zone where one sign-in
  // covers every Rhino app. /api/* stays served here: a CORS preflight cannot
  // follow a redirect. Temporary (307), so browsers don't cache it for good.
  async redirects() {
    return [
      {
        source: "/:path((?!api/).*)",
        has: [{ type: "host", value: "rhino-access\\.vercel\\.app" }],
        destination: "https://app.rhinoautoglass.mx/:path*",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
