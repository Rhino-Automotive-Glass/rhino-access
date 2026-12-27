// Real integration helpers: every call goes to a disposable local Supabase
// stack (Auth + PostgREST) started by scripts/db/access-db.sh. Nothing is
// mocked except Next's request context (cookies/headers), which is how the
// route handlers receive the real session.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';
import nextHeaders from 'next/headers';
import { NextRequest } from 'next/server';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { getAuthCookieOptions } from '@rhino-automotive-glass/auth-ui/deployment';
import { getInstallation } from '@/app/lib/installation';

export type EnvName = 'a' | 'b';

export interface Env {
  name: EnvName;
  url: string;
  anon: string;
  service: string;
  container: string;
  ownerId: string;
  ownerEmail: string;
  ownerPassword: string;
  /** The stack's mail catcher (Mailpit), where Auth delivers its emails. */
  mail: string;
  /**
   * The app identity of this installation (Phase 2 deployment mode), matching
   * the Auth URLs `access-db.sh integration` starts the stack with:
   * a is Access only, b is Access and Stock.
   */
  app: Record<string, string>;
  /** Where Access runs: the origin route requests are made on. */
  origin: string;
}

const IDENTITIES: Record<EnvName, Record<string, string>> = {
  a: { NEXT_PUBLIC_CUSTOMER_ID: 'local-a', NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
    NEXT_PUBLIC_ACCESS_URL: 'http://localhost:3000' },
  b: { NEXT_PUBLIC_CUSTOMER_ID: 'local-b', NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
    NEXT_PUBLIC_ACCESS_URL: 'http://localhost:3000', NEXT_PUBLIC_STOCK_URL: 'http://localhost:3001' },
};

/** Variables an installation must not inherit from another test or the shell. */
const CLEARED = ['NEXT_PUBLIC_STOCK_URL', 'NEXT_PUBLIC_AUTH_COOKIE_MODE', 'NEXT_PUBLIC_AUTH_COOKIE_DOMAIN',
  'NEXT_PUBLIC_BRAND_PROFILE', 'NEXT_PUBLIC_BRAND_NAME', 'NEXT_PUBLIC_BRAND_ORGANIZATION', 'NEXT_PUBLIC_BRAND_LOGO',
  'NEXT_PUBLIC_BRAND_AUTH_BACKGROUND', 'INVITE_APP_URL'];

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set: run npm run test:integration`);
  return value;
}

export function env(name: EnvName): Env {
  const prefix = `ACCESS_IT_${name.toUpperCase()}_`;
  const url = required(prefix + 'URL');
  // Refuse anything but the disposable local stacks.
  const expected = name === 'a' ? 'http://127.0.0.1:57321' : 'http://127.0.0.1:57421';
  if (url !== expected) throw new Error(`Refusing ${url}: integration tests only run against ${expected}`);
  return {
    name, url,
    anon: required(prefix + 'ANON'),
    service: required(prefix + 'SERVICE'),
    container: required(prefix + 'DB'),
    ownerId: required(prefix + 'OWNER_ID'),
    ownerEmail: required('ACCESS_IT_OWNER_EMAIL'),
    ownerPassword: required(prefix + 'OWNER_PASSWORD'),
    mail: name === 'a' ? 'http://127.0.0.1:57324' : 'http://127.0.0.1:57424',
    app: IDENTITIES[name],
    origin: IDENTITIES[name].NEXT_PUBLIC_ACCESS_URL,
  };
}

/**
 * Makes the route handlers this installation's Access: its app identity and
 * its project's URL and keys. Every variable is set or cleared, so nothing
 * comes from another installation, the shell or a .env file.
 */
export function actAs(e: Env, extra: Record<string, string | undefined> = {}) {
  for (const key of CLEARED) delete process.env[key];
  Object.assign(process.env, e.app, {
    NEXT_PUBLIC_SUPABASE_URL: e.url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: e.anon,
    SUPABASE_SERVICE_ROLE_KEY: e.service,
  });
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  return getInstallation();
}

/** The session cookie name the installation's clients read and write. */
export function sessionCookie(e: Env) {
  actAs(e);
  return getAuthCookieOptions(undefined, getInstallation().deployment).name!;
}

export const runId = randomBytes(4).toString('hex');

const noPersist = { auth: { autoRefreshToken: false, persistSession: false } };

/** Service-role client: Auth Admin API only (creating test identities). */
export function adminClient(e: Env) {
  return createClient(e.url, e.service, noPersist);
}

export function anonClient(e: Env) {
  return createClient(e.url, e.anon, noPersist);
}

export interface Account { id: string; email: string; password: string }

/** A confirmed Auth user created through the Auth Admin API. */
export async function createAccount(e: Env, label: string, email?: string): Promise<Account> {
  const address = email ?? `${label}-${runId}@example.test`;
  const password = randomBytes(15).toString('base64');
  const { data, error } = await adminClient(e).auth.admin.createUser({
    email: address, password, email_confirm: true,
  });
  if (error || !data.user) throw new Error(`createUser ${address} on ${e.name}: ${error?.message}`);
  return { id: data.user.id, email: address, password };
}

/** Signs in through Auth and returns the session plus a client using it. */
export async function signIn(e: Env, email: string, password: string) {
  const client = anonClient(e);
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error(`sign-in ${email} on ${e.name}: ${error?.message}`);
  return { session: data.session, client: userClient(e, data.session.access_token) };
}

export function userClient(e: Env, accessToken: string): SupabaseClient {
  return createClient(e.url, e.anon, {
    ...noPersist, global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/**
 * Points the route handlers at environment `e` and at `session`, the way a
 * browser cookie would. Restored after the test by the test context.
 */
export function asUser(t: TestContext, e: Env, session: Session | null) {
  const cookieName = sessionCookie(e);
  t.mock.method(nextHeaders, 'headers', async () => new Headers({ host: new URL(e.origin).host }));
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => (session ? [{ name: cookieName, value: JSON.stringify(session) }] : []),
    set: () => {},
  }));
}

export function jsonRequest(path: string, method = 'GET', body?: unknown) {
  return new NextRequest((process.env.NEXT_PUBLIC_ACCESS_URL ?? 'http://localhost:3000') + path, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json' },
  });
}

export const params = (userId: string) => ({ params: Promise.resolve({ userId }) });

/** The operator's runner: the trusted path for bootstrap and registration. */
export function runner(e: Env, ...args: string[]) {
  return execFileSync('bash', ['scripts/db/access-db.sh', ...args, '--env', e.name], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Database-owner SQL in this environment's container (test setup only). */
export function ownerSql(e: Env, sql: string) {
  if (!/^supabase_db_rhino-access-local-[ab]$/.test(e.container)) throw new Error('Unexpected container');
  return execFileSync('docker', ['exec', '-i', e.container, 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-d', 'postgres'], { input: sql, encoding: 'utf8' }).trim();
}

export async function roleId(client: SupabaseClient, name: string) {
  const { data, error } = await client.from('roles').select('id').eq('name', name).single();
  if (error) throw error;
  return data.id as string;
}

/** A browser's cookie jar for the installation's Access origin, shared by every handler call. */
export function browser(t: TestContext, e: Env, jar = new Map<string, string>(), host = new URL(e.origin).host) {
  actAs(e);
  t.mock.method(nextHeaders, 'headers', async () => new Headers({ host }));
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (value === '' || options?.maxAge === 0) jar.delete(name); else jar.set(name, value);
    },
  }));
  return jar;
}

/** The newest email Auth delivered to `to` on this stack (Mailpit), waiting up to 10 s. */
export async function mailTo(e: Env, to: string, after = 0) {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`${e.mail}/api/v1/search?query=${encodeURIComponent('to:' + to)}`)).json();
    const id = (list.messages ?? []).find((m: { Created: string }) => Date.parse(m.Created) >= after)?.ID;
    if (id) return (await fetch(`${e.mail}/api/v1/message/${id}`)).json();
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('No email for ' + to);
}
