/**
 * The identity of this Access installation: one validated value shared by the
 * build (next.config.ts), the server (clients, proxy, callback, routes) and
 * the browser (clients, auth screens, launcher).
 *
 * It is chosen at build/deployment time from these variables and nothing
 * else: never from a request's Host or X-Forwarded-* headers, a query string,
 * stored data or branding.
 *
 * | Variable | |
 * | --- | --- |
 * | NEXT_PUBLIC_CUSTOMER_ID | stable installation ID (`customer-a`, or `rhino`) |
 * | NEXT_PUBLIC_SITE_URL | this app's canonical origin; in Access, the Access URL |
 * | NEXT_PUBLIC_ACCESS_URL | Access's origin |
 * | NEXT_PUBLIC_STOCK_URL | Stock's origin, only when the installation has Stock |
 * | NEXT_PUBLIC_AUTH_COOKIE_MODE | `host-only` (default), `shared`, or `rhino-legacy` |
 * | NEXT_PUBLIC_AUTH_COOKIE_DOMAIN | with `shared` only |
 * | NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY | this installation's project |
 * | NEXT_PUBLIC_BRAND_* | looks only (app/lib/branding.ts), checked for consistency |
 *
 * Two modes:
 * - **deployment** (every new customer): the auth-ui `AuthDeployment` from
 *   @rhino-automotive-glass/auth-ui/deployment, host-only cookies unless a
 *   dedicated shared domain is configured, and exactly Access and, when
 *   enabled, Stock as the installation's apps.
 * - **rhino-legacy** (`NEXT_PUBLIC_CUSTOMER_ID=rhino`,
 *   `NEXT_PUBLIC_AUTH_COOKIE_MODE=rhino-legacy`): Rhino's current behavior,
 *   unchanged: auth-ui without a deployment (shared session on
 *   *.app.rhinoautoglass.mx), and the Rhino apps of RHINO_APP_ORIGINS as the
 *   trusted launcher destinations.
 *
 * Missing or conflicting settings throw. There is no default installation
 * and no fallback to Rhino, VERCEL_URL or request headers. Messages name the
 * variable, never its value.
 */
import {
  authDeploymentFromEnv,
  AuthDeploymentError,
  type AuthDeployment,
} from '@rhino-automotive-glass/auth-ui/deployment';
import { resolveBranding, type Branding } from './branding';

export const RHINO_CUSTOMER_ID = 'rhino';

/**
 * Rhino's shared production project. The same ref heads
 * scripts/db/protected-projects (tests/installation.test.ts keeps them
 * equal). No other installation may point at it.
 */
export const RHINO_PROJECT_REF = 'uzgomevojvzdzfunjhdr';

/**
 * The trusted mapping of Rhino's existing apps (connected_apps.key → origin),
 * as production's registry holds them (tests/fixtures/rhino-registry.expected.tsv).
 * Only the rhino installation uses it. A stored launcher URL outside it is
 * refused there, as any stored URL outside an installation's apps is.
 */
export const RHINO_APP_ORIGINS: Readonly<Record<string, string>> = Object.freeze({
  access: 'https://app.rhinoautoglass.mx',
  origin: 'https://origin.app.rhinoautoglass.mx',
  code: 'https://code.app.rhinoautoglass.mx',
  stock: 'https://stock.app.rhinoautoglass.mx',
  plan: 'https://plan.app.rhinoautoglass.mx',
  catalog: 'https://catalog.app.rhinoautoglass.mx',
  landing_catalog: 'https://rhinoautoglass.mx',
});

/** Rhino apps that run auth-ui's /auth/callback, so they can receive invitations. */
const RHINO_INVITE_APPS = ['access', 'origin', 'code', 'stock', 'plan', 'catalog'] as const;

/** Rhino's brand assets, never shown by another installation. */
const RHINO_ASSETS = ['/rhino-logo.png', '/parabrisas-medallones-van-camioneta-autobuses.webp'];

export interface InstallationEnv {
  NEXT_PUBLIC_CUSTOMER_ID?: string;
  NEXT_PUBLIC_SITE_URL?: string;
  NEXT_PUBLIC_ACCESS_URL?: string;
  NEXT_PUBLIC_STOCK_URL?: string;
  NEXT_PUBLIC_AUTH_COOKIE_MODE?: string;
  NEXT_PUBLIC_AUTH_COOKIE_DOMAIN?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  NEXT_PUBLIC_BRAND_PROFILE?: string;
  NEXT_PUBLIC_BRAND_NAME?: string;
  NEXT_PUBLIC_BRAND_ORGANIZATION?: string;
  NEXT_PUBLIC_BRAND_LOGO?: string;
  NEXT_PUBLIC_BRAND_AUTH_BACKGROUND?: string;
}

export interface Installation {
  customerId: string;
  mode: 'deployment' | 'rhino-legacy';
  /** Pass to every auth-ui entry point. `undefined` in rhino-legacy mode. */
  deployment: AuthDeployment | undefined;
  /** This Access's own origin, when the settings name it. */
  accessOrigin: string | null;
  /**
   * Every app of this installation Access may send people to, by
   * connected_apps.key, with its exact origin. Anything else is foreign.
   */
  apps: Readonly<Record<string, string>>;
  /** Keys of `apps` whose /auth/callback may receive invitations. */
  inviteApps: readonly string[];
  stockEnabled: boolean;
  branding: Branding;
  /**
   * Scope of sign-out. Deployment mode ends only this app's session (host-only
   * cookies: Stock keeps its own; shared cookie: one cookie for both). Rhino
   * keeps Supabase's default (`global`), as before.
   */
  signOutScope: 'local' | undefined;
}

/** A missing, invalid or conflicting setting. Never carries a value. */
export class InstallationError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'InstallationError';
    this.field = field;
  }
}

const set = (value: string | undefined) => (value === undefined || value.trim() === '' ? undefined : value);

function origin(value: string): string {
  return new URL(value).origin;
}

function isLoopbackHost(hostname: string) {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '[::1]';
}

function isLoopbackSiteOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === 'localhost' && !!url.port && url.origin === value.replace(/\/$/, '');
  } catch {
    return false;
  }
}

/** The `<ref>` of `https://<ref>.supabase.co`; null for other hosts (loopback stacks). */
export function supabaseProjectRef(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const match = /^([a-z0-9]{20})\.supabase\.(co|in)$/.exec(new URL(url).hostname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/** Claims of a Supabase JWT key, or null for other key formats. No signature check: a sanity check only. */
export function jwtClaims(key: string | undefined): Record<string, unknown> | null {
  const parts = key?.split('.');
  if (!parts || parts.length !== 3) return null;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '='));
    const claims = JSON.parse(json);
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

/**
 * The project binding every app instance can check without a secret: the
 * public key is a public key (never a service or secret key), and belongs
 * to the configured project when it says which one.
 */
function checkProject(env: InstallationEnv, customerId: string) {
  const url = set(env.NEXT_PUBLIC_SUPABASE_URL);
  const ref = supabaseProjectRef(url);
  if (customerId !== RHINO_CUSTOMER_ID && ref === RHINO_PROJECT_REF) {
    throw new InstallationError('NEXT_PUBLIC_SUPABASE_URL', 'is Rhino\'s shared project, which only the rhino installation may use');
  }
  const key = set(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (!key) return;
  if (key.startsWith('sb_secret_')) {
    throw new InstallationError('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'is a secret key; use the project\'s public anon or publishable key');
  }
  const claims = jwtClaims(key);
  if (claims) {
    if (claims.role !== 'anon') {
      throw new InstallationError('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'must be the anon key (its role claim is not anon)');
    }
    if (typeof claims.ref === 'string' && ref && claims.ref !== ref) {
      throw new InstallationError('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'belongs to another project than NEXT_PUBLIC_SUPABASE_URL');
    }
  } else if (!key.startsWith('sb_publishable_')) {
    throw new InstallationError('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'is not a Supabase anon or publishable key');
  }
}

function checkBranding(env: InstallationEnv, customerId: string): Branding {
  let branding: Branding;
  try {
    branding = resolveBranding({
      profile: env.NEXT_PUBLIC_BRAND_PROFILE,
      name: env.NEXT_PUBLIC_BRAND_NAME,
      organization: env.NEXT_PUBLIC_BRAND_ORGANIZATION,
      logo: env.NEXT_PUBLIC_BRAND_LOGO,
      authBackground: env.NEXT_PUBLIC_BRAND_AUTH_BACKGROUND,
    });
  } catch (error) {
    // Same rule as every other message here: the variable, never its value.
    const message = (error as Error).message.replace(/"[^"]*"/g, '(value)');
    const field = /NEXT_PUBLIC_BRAND_[A-Z_]+/.exec(message)?.[0] ?? 'NEXT_PUBLIC_BRAND_PROFILE';
    throw new InstallationError(field, message);
  }
  if (customerId === RHINO_CUSTOMER_ID) return branding;
  if (set(env.NEXT_PUBLIC_BRAND_PROFILE)?.trim() === 'rhino') {
    throw new InstallationError('NEXT_PUBLIC_BRAND_PROFILE', 'rhino is reserved for the rhino installation');
  }
  for (const [field, src] of [['NEXT_PUBLIC_BRAND_LOGO', branding.logo], ['NEXT_PUBLIC_BRAND_AUTH_BACKGROUND', branding.authBackground]] as const) {
    if (!src) continue;
    const rhinoHost = src.startsWith('https://') && /(^|\.)rhinoautoglass\.mx$/.test(new URL(src).hostname);
    if (RHINO_ASSETS.includes(src) || rhinoHost) {
      throw new InstallationError(field, 'is a Rhino image, which only the rhino installation may show');
    }
  }
  return branding;
}

function rethrow(error: unknown): never {
  if (error instanceof AuthDeploymentError) throw new InstallationError(error.field, error.message.replace(`${error.field}: `, ''));
  throw error;
}

export function resolveInstallation(env: InstallationEnv): Installation {
  let deployment: AuthDeployment | undefined;
  try {
    deployment = authDeploymentFromEnv({
      NEXT_PUBLIC_CUSTOMER_ID: env.NEXT_PUBLIC_CUSTOMER_ID,
      NEXT_PUBLIC_SITE_URL: env.NEXT_PUBLIC_SITE_URL,
      NEXT_PUBLIC_ACCESS_URL: env.NEXT_PUBLIC_ACCESS_URL,
      NEXT_PUBLIC_STOCK_URL: env.NEXT_PUBLIC_STOCK_URL,
      NEXT_PUBLIC_AUTH_COOKIE_MODE: env.NEXT_PUBLIC_AUTH_COOKIE_MODE,
      NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: env.NEXT_PUBLIC_AUTH_COOKIE_DOMAIN,
      NEXT_PUBLIC_SUPABASE_URL: env.NEXT_PUBLIC_SUPABASE_URL,
    });
  } catch (error) {
    rethrow(error);
  }

  if (!deployment) {
    // rhino-legacy (authDeploymentFromEnv has checked the customer ID and the
    // shape of any URL). Settings that would contradict Rhino's own apps are
    // refused rather than ignored.
    const customerId = RHINO_CUSTOMER_ID;
    const access = set(env.NEXT_PUBLIC_ACCESS_URL);
    if (access && origin(access) !== RHINO_APP_ORIGINS.access) {
      throw new InstallationError('NEXT_PUBLIC_ACCESS_URL', 'must be Rhino Access\'s address with rhino-legacy');
    }
    const stock = set(env.NEXT_PUBLIC_STOCK_URL);
    if (stock && origin(stock) !== RHINO_APP_ORIGINS.stock) {
      throw new InstallationError('NEXT_PUBLIC_STOCK_URL', 'must be Rhino Stock\'s address with rhino-legacy');
    }
    const site = set(env.NEXT_PUBLIC_SITE_URL);
    if (site && origin(site) !== RHINO_APP_ORIGINS.access && !isLoopbackSiteOrigin(origin(site))) {
      throw new InstallationError('NEXT_PUBLIC_SITE_URL', 'must be Rhino Access\'s address, or http://localhost:<port> for local development, with rhino-legacy');
    }
    checkProject(env, customerId);
    return Object.freeze({
      customerId,
      mode: 'rhino-legacy',
      deployment: undefined,
      accessOrigin: site ? origin(site) : null,
      apps: RHINO_APP_ORIGINS,
      inviteApps: RHINO_INVITE_APPS,
      stockEnabled: true,
      branding: checkBranding(env, customerId),
      signOutScope: undefined,
    } satisfies Installation);
  }

  // Deployment mode. auth-ui has validated every origin, the cookie mode and
  // domain, and the Supabase URL's scheme against the apps.
  const [accessOrigin, stockOrigin] = deployment.appOrigins;
  if (deployment.siteOrigin !== accessOrigin) {
    throw new InstallationError('NEXT_PUBLIC_SITE_URL', 'must equal NEXT_PUBLIC_ACCESS_URL: this app is Access');
  }
  checkProject(env, deployment.customerId);
  // Loopback origins are for explicit local tests: they never talk to a hosted
  // project (auth-ui already refuses the reverse).
  const supabaseUrl = set(env.NEXT_PUBLIC_SUPABASE_URL);
  if (supabaseUrl && accessOrigin.startsWith('http://') && !isLoopbackHost(new URL(supabaseUrl).hostname)) {
    throw new InstallationError('NEXT_PUBLIC_SUPABASE_URL', 'must be a loopback project for loopback app origins');
  }
  const apps: Record<string, string> = { access: accessOrigin };
  if (stockOrigin) apps.stock = stockOrigin;
  return Object.freeze({
    customerId: deployment.customerId,
    mode: 'deployment',
    deployment,
    accessOrigin,
    apps: Object.freeze(apps),
    inviteApps: Object.freeze(Object.keys(apps)),
    stockEnabled: !!stockOrigin,
    branding: checkBranding(env, deployment.customerId),
    signOutScope: 'local',
  } satisfies Installation);
}

let cached: { key: string; value: Installation } | undefined;

/**
 * This build's installation. Each variable is named literally so Next.js
 * inlines the NEXT_PUBLIC_ values into client bundles at build time; the
 * same values reach the server. Resolved on first use (not at import), so a
 * misconfiguration surfaces where the build validates it (next.config.ts)
 * or as an error on the request that needs it, never as a silent default.
 */
export function getInstallation(): Installation {
  const env: InstallationEnv = {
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
  };
  const key = JSON.stringify(env);
  if (cached?.key !== key) cached = { key, value: resolveInstallation(env) };
  return cached.value;
}

/**
 * The exact URL a launcher entry may open: the stored connected_apps.url,
 * only when its origin is the installation's own origin for that app key.
 * null for an app outside the installation, a missing or non-http(s) URL,
 * credentials, or any other origin, whatever the database says.
 */
export function trustedAppUrl(installation: Pick<Installation, 'apps'>, key: string, stored: string | null | undefined): string | null {
  const expected = Object.prototype.hasOwnProperty.call(installation.apps, key) ? installation.apps[key] : undefined;
  if (!expected || !stored) return null;
  let url: URL;
  try {
    url = new URL(stored);
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
  return url.origin === expected ? url.href : null;
}

export function isInstalledApp(installation: Pick<Installation, 'apps'>, key: string) {
  return Object.prototype.hasOwnProperty.call(installation.apps, key);
}

/**
 * Host redirects that belong to the rhino installation only: the old
 * rhino-access.vercel.app address sends pages (not /api/*) to the same path
 * on app.rhinoautoglass.mx. No other installation inherits it.
 */
export function installationRedirects(installation: Pick<Installation, 'customerId'>) {
  if (installation.customerId !== RHINO_CUSTOMER_ID) return [];
  return [
    {
      source: '/:path((?!api/).*)',
      has: [{ type: 'host' as const, value: 'rhino-access\\.vercel\\.app' }],
      destination: 'https://app.rhinoautoglass.mx/:path*',
      permanent: false,
    },
  ];
}
