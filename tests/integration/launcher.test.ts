// Real integration: module registration and activation on environment "a",
// observed through /api/me/permissions and the launcher's own filter.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET as me } from '@/app/api/me/permissions/route';
import { GET as adminApps } from '@/app/api/admin/apps/route';
import { PUT as putRole } from '@/app/api/admin/users/[userId]/role/route';
import { getLauncherApps } from '@/app/lib/launcher/apps';
import type { ConnectedApp } from '@/app/lib/rbac/types';
import { asUser, createAccount, env, jsonRequest, ownerSql, params, roleId, runner, signIn } from './helpers';
import type { TestContext } from 'node:test';
import type { Session } from '@supabase/supabase-js';

const A = env('a');
let viewer: { session: Session; client: import('@supabase/supabase-js').SupabaseClient };
let ownerSession: Session;

async function launcher(t: TestContext) {
  t.mock.restoreAll();
  asUser(t, A, viewer.session);
  const response = await me(jsonRequest('/api/me/permissions'));
  assert.equal(response.status, 200);
  const body = await response.json();
  return { body, cards: getLauncherApps(body.apps, body.permissions) };
}

test('setup: a viewer on an installation without optional apps', async (t) => {
  const owner = await signIn(A, A.ownerEmail, A.ownerPassword);
  ownerSession = owner.session;
  const account = await createAccount(A, 'launcher-viewer');
  asUser(t, A, ownerSession);
  const response = await putRole(jsonRequest('/x', 'PUT', { role_id: await roleId(owner.client, 'viewer') }),
    params(account.id));
  assert.equal(response.status, 200);
  viewer = await signIn(A, account.email, account.password);
  assert.equal(ownerSql(A, `SELECT count(*) FROM public.connected_apps WHERE key = 'demo_module'`), '0');
  const { cards } = await launcher(t);
  assert.deepEqual(cards, []);
});

test('a registered app starts inactive: permissions work, no launcher card', async (t) => {
  runner(A, 'register', 'tests/fixtures/modules/demo.sql');
  const { body, cards } = await launcher(t);
  assert.ok(body.permissions.some((p: { app: string; action: string }) => p.app === 'demo_module' && p.action === 'view'));
  const demo = body.apps.find((app: ConnectedApp) => app.key === 'demo_module');
  assert.equal(demo.is_active, false);
  assert.equal(demo.url, null, 'a new app must not inherit any URL');
  assert.deepEqual(cards, []);
});

test('activation (with the installation URL) shows the card', async (t) => {
  runner(A, 'activate', 'demo_module', '--url', 'https://demo.example.test');
  const { cards } = await launcher(t);
  assert.deepEqual(cards.map((card) => [card.app.key, card.app.url, card.actions]),
    [['demo_module', 'https://demo.example.test', ['view']]]);
});

test('deactivation hides the card without changing authorization', async (t) => {
  runner(A, 'deactivate', 'demo_module');
  const { body, cards } = await launcher(t);
  assert.deepEqual(cards, []);
  assert.equal((await viewer.client.rpc('user_has_permission',
    { p_app: 'demo_module', p_action: 'view', p_resource: 'widgets' })).data, true);
  assert.ok(body.permissions.some((p: { app: string }) => p.app === 'demo_module'));

  // Administrators still see the app, marked inactive, with its counts.
  t.mock.restoreAll();
  asUser(t, A, ownerSession);
  const apps = (await (await adminApps(jsonRequest('/api/admin/apps'))).json()).data as
    (ConnectedApp & { total_permissions: number; users_with_access: number })[];
  const demo = apps.find((app) => app.key === 'demo_module')!;
  assert.equal(demo.is_active, false);
  assert.equal(demo.total_permissions, 3);
  assert.ok(demo.users_with_access >= 1);
});

test('missing metadata breaks nothing and enables nothing; registering again restores it', async (t) => {
  ownerSql(A, `SELECT private.access_set_app_active('demo_module', true);
    DELETE FROM public.connected_apps WHERE key = 'demo_module';`);
  const { body, cards } = await launcher(t);
  const fallback = body.apps.find((app: ConnectedApp) => app.key === 'demo_module');
  assert.equal(fallback.is_active, false);
  assert.equal(fallback.url, null);
  assert.deepEqual(cards, []);
  assert.equal((await viewer.client.rpc('user_has_permission',
    { p_app: 'demo_module', p_action: 'view', p_resource: 'widgets' })).data, true);

  runner(A, 'register', 'tests/fixtures/modules/demo.sql');
  assert.equal(ownerSql(A, `SELECT is_active || '|' || COALESCE(url, '') FROM public.connected_apps
    WHERE key = 'demo_module'`), 'false|');
  assert.equal(ownerSql(A, `SELECT count(*) FROM public.permissions WHERE app = 'demo_module'`), '3');
});
