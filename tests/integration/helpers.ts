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
}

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
  };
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
  process.env.NEXT_PUBLIC_SUPABASE_URL = e.url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = e.anon;
  process.env.SUPABASE_SERVICE_ROLE_KEY = e.service;
  const cookieName = `sb-${new URL(e.url).hostname.split('.')[0]}-auth-token`;
  t.mock.method(nextHeaders, 'headers', async () => new Headers({ host: 'localhost:3000' }));
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => (session ? [{ name: cookieName, value: JSON.stringify(session) }] : []),
    set: () => {},
  }));
}

export function jsonRequest(path: string, method = 'GET', body?: unknown) {
  return new NextRequest('http://localhost:3000' + path, {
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
