// The installation identity (app/lib/installation.ts) and its wiring into
// every auth entry point. Mocked: Supabase is never reached; requests are
// built in memory. Real stacks: tests/integration/deployment.test.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import nextHeaders from 'next/headers';
import { getAuthCookieOptions } from '@rhino-automotive-glass/auth-ui/deployment';
import {
  getInstallation,
  installationRedirects,
  InstallationError,
  RHINO_APP_ORIGINS,
  RHINO_PROJECT_REF,
  resolveInstallation,
  trustedAppUrl,
  type InstallationEnv,
} from '@/app/lib/installation';
import { resolveInviteTarget } from '@/app/lib/auth/inviteTarget';
import { assertAdminProject, createAdminClient } from '@/app/lib/supabase/admin';
import { proxy } from '@/app/lib/auth/proxy';
import { GET as callback } from '@/app/auth/callback/route';
import { CUSTOMER_C, CUSTOMER_T, PROJECT, RHINO_LEGACY, setEnv, withEnv } from './fixtures/installation';

const A: InstallationEnv = {
  NEXT_PUBLIC_CUSTOMER_ID: 'customer-a',
  NEXT_PUBLIC_SITE_URL: 'http://localhost:3301',
  NEXT_PUBLIC_ACCESS_URL: 'http://localhost:3301',
  NEXT_PUBLIC_STOCK_URL: 'http://localhost:3201',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57321',
};
const B: InstallationEnv = { ...A, NEXT_PUBLIC_CUSTOMER_ID: 'customer-b', NEXT_PUBLIC_SITE_URL: 'http://localhost:3302',
  NEXT_PUBLIC_ACCESS_URL: 'http://localhost:3302', NEXT_PUBLIC_STOCK_URL: 'http://localhost:3202' };
const C: InstallationEnv = { NEXT_PUBLIC_CUSTOMER_ID: 'customer-c', NEXT_PUBLIC_SITE_URL: 'http://localhost:3303',
  NEXT_PUBLIC_ACCESS_URL: 'http://localhost:3303', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57421' };
const LEGACY: InstallationEnv = { NEXT_PUBLIC_CUSTOMER_ID: 'rhino', NEXT_PUBLIC_AUTH_COOKIE_MODE: 'rhino-legacy',
  NEXT_PUBLIC_BRAND_PROFILE: 'rhino' };

/** A JWT-shaped key with the given claims (unsigned: only its claims are read). */
function jwt(claims: Record<string, unknown>) {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}.signature`;
}

function refused(env: InstallationEnv, field: string) {
  assert.throws(() => resolveInstallation(env), (error: unknown) => {
    assert.ok(error instanceof InstallationError, String(error));
    assert.equal(error.field, field, error.message);
    return true;
  });
}

// ── Resolution ─────────────────────────────────────────────────────────────

test('A, B and C: separate identities from identical source', () => {
  const a = resolveInstallation(A), b = resolveInstallation(B), c = resolveInstallation(C);
  assert.deepEqual([a.mode, a.customerId, a.apps, a.stockEnabled, a.signOutScope],
    ['deployment', 'customer-a', { access: 'http://localhost:3301', stock: 'http://localhost:3201' }, true, 'local']);
  assert.deepEqual([b.customerId, b.apps.stock], ['customer-b', 'http://localhost:3202']);
  assert.deepEqual([c.apps, c.stockEnabled, c.inviteApps], [{ access: 'http://localhost:3303' }, false, ['access']]);
  assert.equal(a.deployment?.cookieMode, 'host-only', 'new customers default to host-only cookies');
  // Distinct, consistent session storage names, even for two apps on localhost.
  const names = [a, b, c].map((i) => getAuthCookieOptions(undefined, i.deployment).name);
  assert.equal(new Set(names).size, 3);
  assert.ok(names.every((n) => /^sb-customer-[abc]-[0-9a-f]{8}-auth-token$/.test(n!)), names.join());
  // Neutral looks for every customer without branding variables.
  assert.equal(a.branding.productName, 'Access');
  assert.equal(a.branding.logo, null);
});

test('rhino-legacy: Rhino\'s behavior and its trusted app mapping, explicitly', () => {
  const r = resolveInstallation(LEGACY);
  assert.deepEqual([r.mode, r.customerId, r.deployment, r.signOutScope], ['rhino-legacy', 'rhino', undefined, undefined]);
  assert.equal(r.apps, RHINO_APP_ORIGINS);
  assert.equal(r.branding.productName, 'Rhino Access');
  // The legacy cookie options: the shared zone on Rhino hosts, host-only elsewhere.
  assert.deepEqual(getAuthCookieOptions('code.app.rhinoautoglass.mx', r.deployment), { domain: 'app.rhinoautoglass.mx' });
  assert.deepEqual(getAuthCookieOptions('rhino-access.vercel.app', r.deployment), {});
  // Local development of Rhino against a loopback stack.
  assert.equal(resolveInstallation({ ...LEGACY, NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57321' }).accessOrigin, 'http://localhost:3000');
});

test('shared session needs a dedicated customer domain covering only its apps', () => {
  const shared = resolveInstallation({ NEXT_PUBLIC_CUSTOMER_ID: 'customer-a',
    NEXT_PUBLIC_SITE_URL: 'https://access.apps.customer-a.example', NEXT_PUBLIC_ACCESS_URL: 'https://access.apps.customer-a.example',
    NEXT_PUBLIC_STOCK_URL: 'https://stock.apps.customer-a.example', NEXT_PUBLIC_AUTH_COOKIE_MODE: 'shared',
    NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: 'apps.customer-a.example', NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co' });
  assert.equal(shared.deployment?.cookieDomain, 'apps.customer-a.example');
  const base = { NEXT_PUBLIC_CUSTOMER_ID: 'customer-a', NEXT_PUBLIC_AUTH_COOKIE_MODE: 'shared' };
  for (const [site, domain] of [
    ['https://access-a.vercel.app', 'vercel.app'],
    ['https://access.customer-a.example', 'customer-a.example'],
    ['https://access.apps.customer-a.example', 'other.example'],
    ['https://access.app.rhinoautoglass.mx', 'app.rhinoautoglass.mx'],
  ]) {
    assert.throws(() => resolveInstallation({ ...base, NEXT_PUBLIC_SITE_URL: site, NEXT_PUBLIC_ACCESS_URL: site,
      NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: domain }), InstallationError, domain);
  }
});

test('missing settings never fall back to another installation', () => {
  refused({}, 'NEXT_PUBLIC_CUSTOMER_ID');
  refused({ NEXT_PUBLIC_CUSTOMER_ID: 'customer-a' }, 'NEXT_PUBLIC_SITE_URL');
  refused({ ...A, NEXT_PUBLIC_ACCESS_URL: undefined }, 'NEXT_PUBLIC_ACCESS_URL');
  refused({ NEXT_PUBLIC_AUTH_COOKIE_MODE: 'rhino-legacy' }, 'NEXT_PUBLIC_AUTH_COOKIE_MODE');
  refused({ ...A, NEXT_PUBLIC_CUSTOMER_ID: '' }, 'NEXT_PUBLIC_CUSTOMER_ID');
});

test('invalid origins: https outside loopback tests, exact roots only, no unknown hosts', () => {
  for (const site of ['http://access.customer.example', 'https://access.customer.example/path', 'https://access.customer.example?x=1',
    'https://access.customer.example#x', 'https://user:pw@access.customer.example', 'http://127.0.0.1:3301',
    'https://access.customer.example:443', 'https://203.0.113.5', 'access.customer.example']) {
    refused({ NEXT_PUBLIC_CUSTOMER_ID: 'customer-a', NEXT_PUBLIC_SITE_URL: site, NEXT_PUBLIC_ACCESS_URL: site }, 'NEXT_PUBLIC_SITE_URL');
  }
  refused({ ...A, NEXT_PUBLIC_CUSTOMER_ID: 'Customer A' }, 'NEXT_PUBLIC_CUSTOMER_ID');
  refused({ ...A, NEXT_PUBLIC_AUTH_COOKIE_MODE: 'everywhere' }, 'NEXT_PUBLIC_AUTH_COOKIE_MODE');
  refused({ ...A, NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: 'localhost' }, 'NEXT_PUBLIC_AUTH_COOKIE_DOMAIN');
});

test('conflicting app and project mappings are refused', () => {
  refused({ ...A, NEXT_PUBLIC_SITE_URL: 'http://localhost:3201' }, 'NEXT_PUBLIC_SITE_URL'); // Access built as Stock
  refused({ ...A, NEXT_PUBLIC_STOCK_URL: 'http://localhost:3301' }, 'NEXT_PUBLIC_STOCK_URL');
  refused({ ...A, NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co' }, 'NEXT_PUBLIC_SUPABASE_URL'); // loopback apps
  refused({ ...CUSTOMER_T, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57321' } as InstallationEnv, 'NEXT_PUBLIC_SUPABASE_URL');
  refused({ ...CUSTOMER_T, NEXT_PUBLIC_SUPABASE_URL: `https://${RHINO_PROJECT_REF}.supabase.co` } as InstallationEnv,
    'NEXT_PUBLIC_SUPABASE_URL');
  // Rhino settings that contradict its own apps.
  refused({ ...LEGACY, NEXT_PUBLIC_STOCK_URL: 'https://stock.customer.example' }, 'NEXT_PUBLIC_STOCK_URL');
  refused({ ...LEGACY, NEXT_PUBLIC_ACCESS_URL: 'https://access.customer.example' }, 'NEXT_PUBLIC_ACCESS_URL');
  refused({ ...LEGACY, NEXT_PUBLIC_SITE_URL: 'https://access.customer.example' }, 'NEXT_PUBLIC_SITE_URL');
  refused({ ...LEGACY, NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: 'app.rhinoautoglass.mx' }, 'NEXT_PUBLIC_AUTH_COOKIE_DOMAIN');
  refused({ ...LEGACY, NEXT_PUBLIC_CUSTOMER_ID: 'customer-a' }, 'NEXT_PUBLIC_AUTH_COOKIE_MODE');
  // Only the rhino installation uses Rhino's domain.
  refused({ ...A, NEXT_PUBLIC_SITE_URL: 'https://x.app.rhinoautoglass.mx', NEXT_PUBLIC_ACCESS_URL: 'https://x.app.rhinoautoglass.mx',
    NEXT_PUBLIC_STOCK_URL: undefined, NEXT_PUBLIC_SUPABASE_URL: undefined }, 'NEXT_PUBLIC_ACCESS_URL');
});

test('the public key must be this project\'s anon key, never a service or secret key', () => {
  const url = 'https://abcdefghijklmnopqrst.supabase.co';
  const env = { ...CUSTOMER_T, NEXT_PUBLIC_SUPABASE_URL: url } as InstallationEnv;
  assert.ok(resolveInstallation({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'abcdefghijklmnopqrst' }) }));
  assert.ok(resolveInstallation({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_x' }));
  refused({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: 'service_role', ref: 'abcdefghijklmnopqrst' }) }, 'NEXT_PUBLIC_SUPABASE_ANON_KEY');
  refused({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'zyxwvutsrqponmlkjihg' }) }, 'NEXT_PUBLIC_SUPABASE_ANON_KEY');
  refused({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_x' }, 'NEXT_PUBLIC_SUPABASE_ANON_KEY');
  refused({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'not-a-key' }, 'NEXT_PUBLIC_SUPABASE_ANON_KEY');
});

test('branding never decides access, and Rhino\'s brand stays Rhino\'s', () => {
  // Same apps, cookie and project for two brands.
  const plain = resolveInstallation(A);
  const branded = resolveInstallation({ ...A, NEXT_PUBLIC_BRAND_NAME: 'Acme', NEXT_PUBLIC_BRAND_LOGO: 'https://cdn.acme.example/l.png' });
  assert.deepEqual([branded.apps, branded.deployment], [plain.apps, plain.deployment]);
  assert.equal(branded.branding.productName, 'Acme Access');
  refused({ ...A, NEXT_PUBLIC_BRAND_PROFILE: 'rhino' }, 'NEXT_PUBLIC_BRAND_PROFILE');
  refused({ ...A, NEXT_PUBLIC_BRAND_LOGO: '/rhino-logo.png' }, 'NEXT_PUBLIC_BRAND_LOGO');
  refused({ ...A, NEXT_PUBLIC_BRAND_AUTH_BACKGROUND: '/parabrisas-medallones-van-camioneta-autobuses.webp' },
    'NEXT_PUBLIC_BRAND_AUTH_BACKGROUND');
  refused({ ...A, NEXT_PUBLIC_BRAND_LOGO: 'https://cdn.rhinoautoglass.mx/logo.png' }, 'NEXT_PUBLIC_BRAND_LOGO');
  refused({ ...A, NEXT_PUBLIC_BRAND_PROFILE: 'acme' }, 'NEXT_PUBLIC_BRAND_PROFILE');
  assert.throws(() => resolveInstallation({ ...A, NEXT_PUBLIC_BRAND_PROFILE: 'secret-value' }), (e: Error) => !e.message.includes('secret-value'));
});

test('error messages name the variable, never its value', () => {
  const secretish = 'https://user:hunter2@access.customer.example';
  assert.throws(() => resolveInstallation({ NEXT_PUBLIC_CUSTOMER_ID: 'customer-a', NEXT_PUBLIC_SITE_URL: secretish,
    NEXT_PUBLIC_ACCESS_URL: secretish }), (e: Error) => e.message.startsWith('NEXT_PUBLIC_SITE_URL') && !e.message.includes('hunter2'));
});

test('the Rhino project ref agrees with scripts/db/protected-projects', () => {
  const first = readFileSync('scripts/db/protected-projects', 'utf8').split('\n').find((l) => /^[a-z]{20}\b/.test(l));
  assert.equal(first?.split(/\s+/)[0], RHINO_PROJECT_REF);
});

test('getInstallation reads the build-time variables and follows changes', (t) => {
  withEnv(t, { ...PROJECT, ...CUSTOMER_C, NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co' });
  assert.equal(getInstallation().customerId, 'customer-c');
  assert.equal(getInstallation(), getInstallation(), 'stable while the settings are');
  setEnv(CUSTOMER_T);
  assert.equal(getInstallation().customerId, 'customer-t');
});

// ── Launcher destinations, invitations, redirects ─────────────────────────

test('trustedAppUrl: only the installation\'s own origin for that key', () => {
  const t = resolveInstallation(A);
  assert.equal(trustedAppUrl(t, 'stock', 'http://localhost:3201/x'), 'http://localhost:3201/x');
  assert.equal(trustedAppUrl(t, 'stock', 'http://localhost:3301'), null, 'Access\'s origin is not Stock\'s');
  assert.equal(trustedAppUrl(t, 'stock', 'http://localhost:3202'), null, 'B\'s Stock');
  assert.equal(trustedAppUrl(t, 'code', RHINO_APP_ORIGINS.code), null);
  assert.equal(trustedAppUrl(t, 'constructor', 'http://localhost:3201'), null);
  assert.equal(trustedAppUrl(resolveInstallation(C), 'stock', 'http://localhost:3201'), null);
});

test('invitation targets: this Access, or an enabled app of the same installation', () => {
  const a = resolveInstallation(A), c = resolveInstallation(C), r = resolveInstallation(LEGACY);
  assert.equal(resolveInviteTarget(a, undefined), null);
  assert.equal(resolveInviteTarget(a, ' '), null);
  assert.equal(resolveInviteTarget(a, 'http://localhost:3201'), 'http://localhost:3201');
  assert.throws(() => resolveInviteTarget(a, 'http://localhost:3202'), InstallationError);
  assert.throws(() => resolveInviteTarget(c, 'http://localhost:3201'), InstallationError);
  assert.equal(resolveInviteTarget(r, 'https://code.app.rhinoautoglass.mx'), 'https://code.app.rhinoautoglass.mx');
  assert.throws(() => resolveInviteTarget(r, 'https://rhinoautoglass.mx'), InstallationError, 'the public site runs no callback');
});

test('the rhino-access.vercel.app redirect belongs to Rhino alone', () => {
  assert.equal(installationRedirects(resolveInstallation(LEGACY)).length, 1);
  assert.deepEqual(installationRedirects(resolveInstallation(A)), []);
  assert.deepEqual(installationRedirects(resolveInstallation(C)), []);
});

// ── Admin client ───────────────────────────────────────────────────────────

test('the admin client checks its key against the configured project first', () => {
  const url = 'https://abcdefghijklmnopqrst.supabase.co';
  const anon = jwt({ role: 'anon', ref: 'abcdefghijklmnopqrst', iss: 'supabase' });
  assert.doesNotThrow(() => assertAdminProject({ url, anonKey: anon, serviceKey: jwt({ role: 'service_role', ref: 'abcdefghijklmnopqrst', iss: 'supabase' }) }));
  assert.doesNotThrow(() => assertAdminProject({ url, anonKey: 'sb_publishable_x', serviceKey: 'sb_secret_x' }));
  for (const [serviceKey, why] of [
    [undefined, /not set/],
    [anon, /equals the public anon key/],
    [jwt({ role: 'anon', ref: 'abcdefghijklmnopqrst', iss: 'supabase', iat: 1 }), /not a service_role key/],
    [jwt({ role: 'service_role', ref: 'zyxwvutsrqponmlkjihg', iss: 'supabase' }), /another project/],
    [jwt({ role: 'service_role', iss: 'supabase-demo' }), /different projects/],
    ['sb_publishable_x', /publishable/],
    ['random', /not a Supabase service key/],
  ] as const) {
    assert.throws(() => assertAdminProject({ url, anonKey: anon, serviceKey }), why);
  }
});

test('the admin client refuses to run in a browser and on an invalid installation', (t) => {
  withEnv(t, { ...PROJECT, ...CUSTOMER_T });
  assert.ok(createAdminClient());
  setEnv({ NEXT_PUBLIC_CUSTOMER_ID: undefined });
  assert.throws(() => createAdminClient(), InstallationError);
  setEnv(CUSTOMER_T);
  (globalThis as { window?: unknown }).window = {};
  t.after(() => { delete (globalThis as { window?: unknown }).window; });
  assert.throws(() => createAdminClient(), /server-only/);
});

test('no client module imports the admin client or reads the service key', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) files.push(path);
    }
  };
  walk('app');
  const source = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
  const resolve = (from: string, spec: string) => {
    const base = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ? join(from, '..', spec) : null;
    if (!base) return null;
    return [base + '.ts', base + '.tsx', join(base, 'index.ts')].find((f) => source.has(f)) ?? null;
  };
  // Everything a 'use client' module reaches through relative or @/ imports.
  const reached = new Set<string>();
  const visit = (file: string) => {
    if (reached.has(file)) return;
    reached.add(file);
    for (const [, spec] of source.get(file)!.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const next = resolve(file, spec);
      if (next) visit(next);
    }
  };
  for (const [file, text] of source) if (/^\s*['"]use client['"]/.test(text)) visit(file);
  assert.ok(reached.size > 5);
  for (const file of reached) {
    assert.notEqual(file, join('app', 'lib', 'supabase', 'admin.ts'), 'a client module reaches the admin client');
    assert.doesNotMatch(source.get(file)!, /SUPABASE_SERVICE_ROLE_KEY/, file);
  }
});

// ── Proxy and callback wiring ──────────────────────────────────────────────

function deploymentEnv(t: import('node:test').TestContext, env: InstallationEnv) {
  withEnv(t, { ...RHINO_LEGACY, NEXT_PUBLIC_CUSTOMER_ID: undefined, NEXT_PUBLIC_AUTH_COOKIE_MODE: undefined,
    ...PROJECT, ...env, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_x' });
  // Any network call fails the test: these requests must be answered locally.
  t.mock.method(globalThis, 'fetch', async (url: string) => { throw new Error('unexpected request to ' + url); });
}

function request(url: string, host?: string, cookie?: string) {
  const headers = new Headers();
  headers.set('host', host ?? new URL(url).host);
  if (cookie) headers.set('cookie', cookie);
  return new NextRequest(url, { headers });
}

test('proxy: only this installation\'s site is served, before any cookie is read', async (t) => {
  deploymentEnv(t, A);
  const ok = await proxy(request('http://localhost:3301/'));
  assert.equal(ok.status, 307);
  assert.equal(new URL(ok.headers.get('location')!, 'http://localhost:3301').pathname, '/login');
  for (const host of ['localhost:3302', 'localhost:3201', '127.0.0.1:3301', 'evil.example', 'localhost.:3301']) {
    const response = await proxy(request('http://localhost:3301/users', host));
    assert.equal(response.status, 400, host);
    assert.equal(response.headers.get('set-cookie'), null, host);
  }
  // The API too: a foreign host never reaches a route handler.
  assert.equal((await proxy(request('http://localhost:3301/api/me/permissions', 'localhost:3302'))).status, 400);
  // Another installation's cookie is ignored and never cleared.
  const b = resolveInstallation(B);
  const foreign = getAuthCookieOptions(undefined, b.deployment).name!;
  const response = await proxy(request('http://localhost:3301/', undefined, `${foreign}=x`));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get('set-cookie'), null);
});

test('proxy: Rhino\'s legacy mode keeps serving its hosts', async (t) => {
  deploymentEnv(t, LEGACY);
  const response = await proxy(request('https://rhino-access.vercel.app/api/me/permissions'));
  assert.notEqual(response.status, 400);
});

test('callback: a link opened on another installation\'s host is refused before Supabase', async (t) => {
  deploymentEnv(t, A);
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(nextHeaders, 'headers', async () => new Headers({ host: 'localhost:3302' }));
  t.mock.method(nextHeaders, 'cookies', async () => ({ getAll: () => [], set: () => {} }));
  const wrong = await callback(request('http://localhost:3302/auth/callback?token_hash=h&type=recovery', 'localhost:3302'));
  assert.equal(wrong.status, 400);
  const incomplete = await callback(request('http://localhost:3301/auth/callback'));
  assert.equal(incomplete.status, 307);
  assert.equal(new URL(incomplete.headers.get('location')!).href, 'http://localhost:3301/login?error=link_incomplete');
  const ambiguous = await callback(request('http://localhost:3301/auth/callback?code=a&code=b'));
  assert.equal(new URL(ambiguous.headers.get('location')!).search, '?error=link_invalid');
});

test('the example deployments in tests/fixtures/deployments resolve, each to its own identity', () => {
  const read = (name: string) => Object.fromEntries(readFileSync(`tests/fixtures/deployments/${name}.env`, 'utf8')
    .split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const resolved = Object.fromEntries(['customer-a', 'customer-b', 'customer-c', 'customer-hosted', 'rhino'].map((name) => {
    const env = read(name);
    assert.ok(!Object.keys(env).some((k) => /KEY|SECRET|PASSWORD/.test(k)), `${name} holds a key`);
    return [name, resolveInstallation({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_x' })];
  }));
  assert.deepEqual(Object.values(resolved).map((i) => i.customerId), ['customer-a', 'customer-b', 'customer-c', 'example', 'rhino']);
  assert.deepEqual(Object.values(resolved).map((i) => i.stockEnabled), [true, true, false, true, true]);
  assert.deepEqual(Object.values(resolved).map((i) => i.branding.productName),
    ['Acme Access', 'Borealis Access', 'Access', 'Example Access', 'Rhino Access']);
  assert.equal(resolveInviteTarget(resolved.rhino, read('rhino').INVITE_APP_URL), 'https://code.app.rhinoautoglass.mx');
  const names = Object.values(resolved).map((i) => getAuthCookieOptions(undefined, i.deployment).name ?? 'legacy');
  assert.equal(new Set(names).size, names.length);
});
