import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import nextHeaders from 'next/headers';
import { NextRequest } from 'next/server';
import { GET as myPermissions } from '@/app/api/me/permissions/route';
import { getLauncherApps } from '@/app/lib/launcher/apps';
import { getFallbackAppMetadata } from '@/app/lib/rbac/permissions';
import type { ConnectedApp, Permission } from '@/app/lib/rbac/types';
import { CUSTOMER_C, CUSTOMER_T, PROJECT, RHINO_LEGACY, sessionCookieName, setEnv } from './fixtures/installation';
import { RHINO_APP_ORIGINS } from '@/app/lib/installation';

// Mocked: Supabase is replaced by intercepted fetch. The same behaviour is
// exercised against real local stacks in tests/integration/launcher.test.ts.
const actor = '20000000-0000-4000-8000-000000000001';

function app(key: string, is_active: boolean, sort_order = 10, url = `https://${key}.example.test`): ConnectedApp {
  return { key, display_name: key.toUpperCase(), description: null, url,
    color: 'bg-blue-500', sort_order, is_active };
}
// Every key above is part of this synthetic installation, so the first tests
// isolate activation and permissions; the installation rules follow below.
const everyApp = { apps: Object.fromEntries(['access', 'stock', 'plan', 'code'].map((k) => [k, `https://${k}.example.test`])) };
function perm(appKey: string, action = 'view'): Permission {
  return { app: appKey, action, resource: null } as Permission;
}

test('launcher shows only active apps the user holds a permission in, never Access itself', () => {
  const apps = [app('access', true, 1), app('stock', true, 2), app('plan', false, 3), app('code', true, 4)];
  const perms = [perm('access', 'manage_users'), perm('stock'), perm('stock', 'create'), perm('plan')];
  const shown = getLauncherApps(apps, perms, everyApp);
  assert.deepEqual(shown.map((entry) => entry.app.key), ['stock']);
  assert.deepEqual(shown[0].actions, ['view', 'create']);
  assert.equal(shown[0].href, 'https://stock.example.test/');
});

test('fallback metadata for an unregistered app is never active', () => {
  const fallback = getFallbackAppMetadata('orphan_app');
  assert.equal(fallback.is_active, false);
  assert.equal(fallback.url, null);
  assert.deepEqual(getLauncherApps([fallback], [perm('orphan_app')], { apps: { orphan_app: 'https://orphan.example.test' } }), []);
});

function fixture(t: TestContext, connectedApps: () => Response, permissions: Permission[]) {
  setEnv(PROJECT);
  const session = {
    access_token: 'test-access', refresh_token: 'test-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: actor },
  };
  t.mock.method(nextHeaders, 'headers', async () => new Headers());
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => [{ name: sessionCookieName(), value: JSON.stringify(session) }],
  }));
  const queries: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/auth/v1/user') return Response.json({ id: actor, email: 'user@example.test' });
    if (parsed.pathname === '/rest/v1/user_roles') return Response.json(null);
    if (parsed.pathname === '/rest/v1/rpc/get_my_permissions') return Response.json(permissions);
    if (parsed.pathname === '/rest/v1/connected_apps') {
      queries.push(parsed.search);
      return connectedApps();
    }
    return Response.json({ message: 'unexpected ' + parsed.pathname }, { status: 500 });
  });
  return queries;
}

const request = () => new NextRequest('https://example.test/api/me/permissions');

setEnv(RHINO_LEGACY);

test('/api/me/permissions keeps a deactivated app inactive even when the user holds its permissions', async (t) => {
  const queries = fixture(t, () => Response.json([app('access', true, 1), app('stock', false, 2)]),
    [perm('stock'), perm('orphan_app')]);
  const response = await myPermissions(request());
  assert.equal(response.status, 200);
  const body = await response.json();
  const byKey = Object.fromEntries(body.apps.map((entry: ConnectedApp) => [entry.key, entry]));
  assert.equal(byKey.stock.is_active, false, 'permission fallback re-enabled a deactivated app');
  assert.equal(byKey.stock.display_name, 'STOCK', 'registry metadata kept for naming');
  assert.equal(byKey.orphan_app.is_active, false);
  assert.ok(!new URLSearchParams(queries[0]).has('is_active'), 'all registered apps are read, active or not');
  assert.deepEqual(getLauncherApps(body.apps, body.permissions, everyApp), []);
});

test('/api/me/permissions enables no app when the registry cannot be read', async (t) => {
  fixture(t, () => Response.json({ code: '42501', message: 'permission denied' }, { status: 403 }),
    [perm('stock'), perm('code')]);
  t.mock.method(console, 'error', () => {});
  const response = await myPermissions(request());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.permissions.length, 2);
  assert.ok(body.apps.every((entry: ConnectedApp) => !entry.is_active));
  assert.deepEqual(getLauncherApps(body.apps, body.permissions, everyApp), []);
});

test('/api/me/permissions reports no role, not viewer, for a user without user_roles row', async (t) => {
  fixture(t, () => Response.json([app('access', true, 1)]), []);
  const body = await (await myPermissions(request())).json();
  assert.equal(body.role, null);
  assert.deepEqual(body.permissions, []);
});

// ── Installation rules (Phase 2A) ──────────────────────────────────────────

const T = { apps: { access: 'https://access.customer.test', stock: 'https://stock.customer.test' } };
const C = { apps: { access: 'https://access.customer-c.test' } };

test('customer with Stock: a card opens only the installation\'s own Stock origin', () => {
  const perms = [perm('stock'), perm('code'), perm('demo_module')];
  const shown = getLauncherApps([
    app('stock', true, 2, 'https://stock.customer.test/inventory?tab=1'),
    app('code', true, 3, 'https://code.app.rhinoautoglass.mx'),
    app('demo_module', true, 4, 'https://demo.customer.test'),
  ], perms, T);
  // Code and the demo module are registered and active, but not part of this installation.
  assert.deepEqual(shown.map((e) => [e.app.key, e.href, e.unavailable]),
    [['stock', 'https://stock.customer.test/inventory?tab=1', null]]);
});

test('a wrong or foreign stored URL is refused even for an enabled app', () => {
  for (const url of ['https://stock.evil.test', 'http://stock.customer.test', 'https://stock.customer.test.evil.test',
    'https://user:pw@stock.customer.test', 'javascript:alert(1)', 'https://access.customer.test', '//stock.customer.test']) {
    const [entry] = getLauncherApps([app('stock', true, 2, url)], [perm('stock')], T);
    assert.equal(entry.href, null, url);
    assert.equal(entry.unavailable, 'untrusted-url', url);
  }
  const [missing] = getLauncherApps([{ ...app('stock', true), url: null }], [perm('stock')], T);
  assert.deepEqual([missing.href, missing.unavailable], [null, 'no-url']);
});

test('Access only: no Stock, Code or Origin card even when registered, active and granted', () => {
  const apps = ['stock', 'code', 'origin'].map((k, i) => app(k, true, i, RHINO_APP_ORIGINS[k]));
  assert.deepEqual(getLauncherApps(apps, apps.map((a) => perm(a.key)), C), []);
});

test('Rhino keeps its authorized apps through the explicit trusted mapping', () => {
  const keys = ['code', 'origin', 'stock', 'plan', 'catalog', 'landing_catalog'];
  const apps = keys.map((k, i) => app(k, true, i, RHINO_APP_ORIGINS[k]));
  const shown = getLauncherApps(apps, apps.map((a) => perm(a.key)), { apps: RHINO_APP_ORIGINS });
  assert.deepEqual(shown.map((e) => e.app.key), keys);
  assert.ok(shown.every((e) => e.href === new URL(RHINO_APP_ORIGINS[e.app.key]).href));
  // A Rhino row pointing elsewhere is refused there too.
  const [bad] = getLauncherApps([app('code', true, 1, 'https://code.evil.test')], [perm('code')], { apps: RHINO_APP_ORIGINS });
  assert.equal(bad.href, null);
});

test('/api/me/permissions drops stored URLs outside the installation before they reach the browser', async (t) => {
  setEnv(CUSTOMER_T);
  t.after(() => setEnv(RHINO_LEGACY));
  fixture(t, () => Response.json([
    app('access', true, 1, 'https://access.customer.test'),
    app('stock', true, 2, 'https://stock.evil.test'),
    app('code', true, 3, 'https://code.app.rhinoautoglass.mx'),
  ]), [perm('stock'), perm('code')]);
  const response = await myPermissions(new NextRequest('https://access.customer.test/api/me/permissions'));
  assert.equal(response.status, 200);
  const body = await response.json();
  const byKey = Object.fromEntries(body.apps.map((entry: ConnectedApp) => [entry.key, entry]));
  assert.equal(byKey.stock.url, null);
  assert.equal(byKey.stock.link_refused, true);
  assert.equal(byKey.code.url, null);
  assert.doesNotMatch(JSON.stringify(body), /evil\.test|rhinoautoglass/);
  const cards = getLauncherApps(body.apps, body.permissions, T);
  assert.deepEqual(cards.map((c) => [c.app.key, c.href, c.unavailable]), [['stock', null, 'untrusted-url']]);
});

test('roleless and viewer stay distinct in a customer installation', async (t) => {
  setEnv(CUSTOMER_C);
  t.after(() => setEnv(RHINO_LEGACY));
  fixture(t, () => Response.json([app('access', true, 1, 'https://access.customer-c.test')]), []);
  const body = await (await myPermissions(new NextRequest('https://access.customer-c.test/api/me/permissions'))).json();
  assert.equal(body.role, null);
});
