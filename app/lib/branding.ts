/**
 * Branding of this installation, from build-time environment variables, so
 * each customer deployment shows its own name and images without code
 * changes. Without any, the app is neutral: "Access", no logo, no
 * organization. An installation never inherits another one's brand.
 *
 * - NEXT_PUBLIC_BRAND_PROFILE   a committed profile: `rhino` (set in Rhino's
 *                               Vercel project). Unknown names fail the build.
 * - NEXT_PUBLIC_BRAND_NAME      short brand before "Access", e.g. "Rhino"
 * - NEXT_PUBLIC_BRAND_ORGANIZATION  legal name in the footer
 * - NEXT_PUBLIC_BRAND_LOGO      square logo: a path under /public or an https URL
 * - NEXT_PUBLIC_BRAND_AUTH_BACKGROUND  sign-in background: same rules
 *
 * Individual variables override the profile. The variables are read with
 * literal names so Next inlines them into client components.
 */
export interface Branding {
  /** Short brand, e.g. "Rhino"; null when neutral. */
  name: string | null;
  /** "Rhino Access", or "Access". */
  productName: string;
  /** Footer legal name; null hides it. */
  organization: string | null;
  /** Logo; null shows a neutral mark. */
  logo: string | null;
  authBackground: string;
}

interface BrandInput {
  profile?: string;
  name?: string;
  organization?: string;
  logo?: string;
  authBackground?: string;
}

const PROFILES: Record<string, Omit<Branding, 'productName'>> = {
  rhino: {
    name: 'Rhino',
    organization: 'Rhino Automotive Glass',
    logo: '/rhino-logo.png',
    authBackground: '/parabrisas-medallones-van-camioneta-autobuses.webp',
  },
};

const NEUTRAL: Omit<Branding, 'productName'> = {
  name: null,
  organization: null,
  logo: null,
  authBackground: '/branding/auth-background.svg',
};

function text(value: string | undefined, label: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 60 || /[\r\n<>]/.test(trimmed)) throw new Error(`${label} must be one line of at most 60 characters`);
  return trimmed;
}

/** A site path ("/logo.png") or an https URL; anything else is refused. */
export function imageSource(value: string | undefined, label: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^\/(?!\/)[^\s?#]*$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* refused below */ }
  throw new Error(`${label} must be a path under /public or an https URL`);
}

export function resolveBranding(input: BrandInput): Branding {
  const profileName = input.profile?.trim();
  let base = NEUTRAL;
  if (profileName) {
    const profile = PROFILES[profileName];
    if (!profile) throw new Error(`Unknown NEXT_PUBLIC_BRAND_PROFILE "${profileName}"`);
    base = profile;
  }
  const name = text(input.name, 'NEXT_PUBLIC_BRAND_NAME') ?? base.name;
  return {
    name,
    productName: name ? `${name} Access` : 'Access',
    organization: text(input.organization, 'NEXT_PUBLIC_BRAND_ORGANIZATION') ?? base.organization,
    logo: imageSource(input.logo, 'NEXT_PUBLIC_BRAND_LOGO') ?? base.logo,
    authBackground: imageSource(input.authBackground, 'NEXT_PUBLIC_BRAND_AUTH_BACKGROUND') ?? base.authBackground,
  };
}

export const branding: Branding = resolveBranding({
  profile: process.env.NEXT_PUBLIC_BRAND_PROFILE,
  name: process.env.NEXT_PUBLIC_BRAND_NAME,
  organization: process.env.NEXT_PUBLIC_BRAND_ORGANIZATION,
  logo: process.env.NEXT_PUBLIC_BRAND_LOGO,
  authBackground: process.env.NEXT_PUBLIC_BRAND_AUTH_BACKGROUND,
});
