// Synthetic installation settings for the unit tests. No real origin,
// project or key: the URLs are *.test / fixture hosts and the keys are
// format-only placeholders.
import type { TestContext } from 'node:test';
import { getAuthCookieOptions } from '@rhino-automotive-glass/auth-ui/deployment';
import { getInstallation } from '@/app/lib/installation';

type Env = Record<string, string | undefined>;

const UNSET: Env = {
  NEXT_PUBLIC_SITE_URL: undefined, NEXT_PUBLIC_ACCESS_URL: undefined, NEXT_PUBLIC_STOCK_URL: undefined,
  NEXT_PUBLIC_AUTH_COOKIE_MODE: undefined, NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: undefined,
  NEXT_PUBLIC_BRAND_PROFILE: undefined, NEXT_PUBLIC_BRAND_NAME: undefined, NEXT_PUBLIC_BRAND_ORGANIZATION: undefined,
  NEXT_PUBLIC_BRAND_LOGO: undefined, NEXT_PUBLIC_BRAND_AUTH_BACKGROUND: undefined, INVITE_APP_URL: undefined,
};

/** Rhino's explicit compatibility configuration. */
export const RHINO_LEGACY: Env = { ...UNSET, NEXT_PUBLIC_CUSTOMER_ID: 'rhino', NEXT_PUBLIC_AUTH_COOKIE_MODE: 'rhino-legacy' };

/** A customer with Access and Stock, host-only cookies. */
export const CUSTOMER_T: Env = {
  ...UNSET, NEXT_PUBLIC_CUSTOMER_ID: 'customer-t',
  NEXT_PUBLIC_SITE_URL: 'https://access.customer.test', NEXT_PUBLIC_ACCESS_URL: 'https://access.customer.test',
  NEXT_PUBLIC_STOCK_URL: 'https://stock.customer.test',
};

/** A customer with Access only. */
export const CUSTOMER_C: Env = {
  ...UNSET, NEXT_PUBLIC_CUSTOMER_ID: 'customer-c',
  NEXT_PUBLIC_SITE_URL: 'https://access.customer-c.test', NEXT_PUBLIC_ACCESS_URL: 'https://access.customer-c.test',
};

export const PROJECT: Env = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fixture',
};

export function setEnv(values: Env) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

/** Sets variables for one test and restores them afterwards. */
export function withEnv(t: TestContext, values: Env) {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  setEnv(values);
  t.after(() => setEnv(saved));
}

/** The session cookie name the current installation's clients use. */
export function sessionCookieName() {
  const name = getAuthCookieOptions(undefined, getInstallation().deployment).name;
  return name ?? `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split('.')[0]}-auth-token`;
}
