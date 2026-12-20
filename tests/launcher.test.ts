import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import nextHeaders from 'next/headers';
import { NextRequest } from 'next/server';
import { GET as myPermissions } from '@/app/api/me/permissions/route';
import { getLauncherApps } from '@/app/lib/launcher/apps';
import { getFallbackAppMetadata } from '@/app/lib/rbac/permissions';
import type { ConnectedApp, Permission } from '@/app/lib/rbac/types';

// Mocked: Supabase is replaced by intercepted fetch. The same behaviour is
// exercised against real local stacks in tests/integration/launcher.test.ts.
const actor = '20000000-0000-4000-8000-000000000001';

function app(key: string, is_active: boolean, sort_order = 10): ConnectedApp {
  return { key, display_name: key.toUpperCase(), description: null, url: `https://${key}.example.test`,
    color: 'bg-blue-500', sort_order, is_active };
}
function perm(appKey: string, action = 'view'): Permission {
  return { app: appKey, action, resource: null } as Permission;
}

test('launcher shows only active apps the user holds a permission in, never Access itself', () => {
  const apps = [app('access', true, 1), app('stock', true, 2), app('plan', false, 3), app('code', true, 4)];
  const perms = [perm('access', 'manage_users'), perm('stock'), perm('stock', 'create'), perm('plan')];
  const shown = getLauncherApps(apps, perms);
  assert.deepEqual(shown.map((entry) => entry.app.key), ['stock']);
  assert.deepEqual(shown[0].actions, ['view', 'create']);
});

test('fallback metadata for an unregistered app is never active', () => {
  const fallback = getFallbackAppMetadata('orphan_app');
  assert.equal(fallback.is_active, false);
  assert.equal(fallback.url, null);
  assert.deepEqual(getLauncherApps([fallback], [perm('orphan_app')]), []);
});

function fixture(t: TestContext, connectedApps: () => Response, permissions: Permission[]) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  const session = {
    access_token: 'test-access', refresh_token: 'test-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: actor },
  };
  t.mock.method(nextHeaders, 'headers', async () => new Headers());
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => [{ name: 'sb-fixture-auth-token', value: JSON.stringify(session) }],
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
  assert.deepEqual(getLauncherApps(body.apps, body.permissions), []);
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
  assert.deepEqual(getLauncherApps(body.apps, body.permissions), []);
});

test('/api/me/permissions reports no role, not viewer, for a user without user_roles row', async (t) => {
  fixture(t, () => Response.json([app('access', true, 1)]), []);
  const body = await (await myPermissions(request())).json();
  assert.equal(body.role, null);
  assert.deepEqual(body.permissions, []);
});
