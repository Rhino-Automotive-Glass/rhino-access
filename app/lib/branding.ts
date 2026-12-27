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
 *
 * Branding is looks only: it never decides access, cookies, redirects or which
 * apps exist. app/lib/installation.ts checks it against the installation (the
 * rhino profile and Rhino's images belong to the rhino installation alone).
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
  /** Tab icon: the profile's, else the logo, else a neutral mark. */
  icon: string;
}

interface BrandInput {
  profile?: string;
  name?: string;
  organization?: string;
  logo?: string;
  authBackground?: string;
}

type Profile = Omit<Branding, 'productName' | 'icon'> & { icon?: string };

const PROFILES: Record<string, Profile> = {
  rhino: {
    name: 'Rhino',
    organization: 'Rhino Automotive Glass',
    logo: '/rhino-logo.png',
    authBackground: '/parabrisas-medallones-van-camioneta-autobuses.webp',
    // The tab icon Rhino has always had (formerly app/favicon.ico).
    icon: '/favicon.ico',
  },
};

const NEUTRAL: Profile = {
  name: null,
  organization: null,
  logo: null,
  authBackground: '/branding/auth-background.svg',
};

/** The neutral mark of BrandMark, as the tab icon of an installation without a logo. */
export const NEUTRAL_ICON = '/branding/icon.svg';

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
  const customLogo = imageSource(input.logo, 'NEXT_PUBLIC_BRAND_LOGO');
  const logo = customLogo ?? base.logo;
  return {
    name,
    productName: name ? `${name} Access` : 'Access',
    organization: text(input.organization, 'NEXT_PUBLIC_BRAND_ORGANIZATION') ?? base.organization,
    logo,
    authBackground: imageSource(input.authBackground, 'NEXT_PUBLIC_BRAND_AUTH_BACKGROUND') ?? base.authBackground,
    icon: (customLogo ? undefined : base.icon) ?? logo ?? NEUTRAL_ICON,
  };
}

export const branding: Branding = resolveBranding({
  profile: process.env.NEXT_PUBLIC_BRAND_PROFILE,
  name: process.env.NEXT_PUBLIC_BRAND_NAME,
  organization: process.env.NEXT_PUBLIC_BRAND_ORGANIZATION,
  logo: process.env.NEXT_PUBLIC_BRAND_LOGO,
  authBackground: process.env.NEXT_PUBLIC_BRAND_AUTH_BACKGROUND,
});
