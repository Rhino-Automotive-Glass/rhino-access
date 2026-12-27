// Real integration: module registration and activation, observed through
// /api/me/permissions and the launcher's own filter, on both installations:
// "a" is Access only, "b" is Access and Stock (tests/integration/helpers.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET as me } from '@/app/api/me/permissions/route';
import { GET as adminApps } from '@/app/api/admin/apps/route';
import { PUT as putRole } from '@/app/api/admin/users/[userId]/role/route';
import { getLauncherApps } from '@/app/lib/launcher/apps';
import { getInstallation } from '@/app/lib/installation';
import type { ConnectedApp } from '@/app/lib/rbac/types';
import { asUser, createAccount, env, jsonRequest, ownerSql, params, roleId, runner, signIn, type Env } from './helpers';
import type { TestContext } from 'node:test';
import type { Session, SupabaseClient } from '@supabase/supabase-js';

const A = env('a');
const B = env('b');
type Signed = { session: Session; client: SupabaseClient };
const viewers: Partial<Record<'a' | 'b', Signed>> = {};
const owners: Partial<Record<'a' | 'b', Signed>> = {};

async function launcher(t: TestContext, e: Env) {
  t.mock.restoreAll();
  asUser(t, e, viewers[e.name]!.session);
  const response = await me(jsonRequest('/api/me/permissions'));
  assert.equal(response.status, 200);
  const body = await response.json();
  return { body, cards: getLauncherApps(body.apps, body.permissions, getInstallation()) };
}

const stockRow = (e: Env) => ownerSql(e, `SELECT is_active || '|' || COALESCE(url, '') FROM public.connected_apps
  WHERE key = 'stock'`);

for (const e of [A, B]) {
  test(`setup ${e.name}: a viewer, no optional app active`, async (t) => {
    const owner = await signIn(e, e.ownerEmail, e.ownerPassword);
    owners[e.name] = owner;
    const account = await createAccount(e, 'launcher-viewer');
    asUser(t, e, owner.session);
    const response = await putRole(jsonRequest('/x', 'PUT', { role_id: await roleId(owner.client, 'viewer') }),
      params(account.id));
    assert.equal(response.status, 200);
    viewers[e.name] = await signIn(e, account.email, account.password);
    assert.equal(ownerSql(e, `SELECT count(*) FROM public.connected_apps WHERE key = 'demo_module'`), '0');
    const { cards } = await launcher(t, e);
    assert.deepEqual(cards, []);
  });
}

// ── Access only (a) ────────────────────────────────────────────────────────

test('a registered app starts inactive: permissions work, no launcher card', async (t) => {
  runner(A, 'register', 'tests/fixtures/modules/demo.sql');
  const { body, cards } = await launcher(t, A);
  assert.ok(body.permissions.some((p: { app: string; action: string }) => p.app === 'demo_module' && p.action === 'view'));
  const demo = body.apps.find((app: ConnectedApp) => app.key === 'demo_module');
  assert.equal(demo.is_active, false);
  assert.equal(demo.url, null, 'a new app must not inherit any URL');
  assert.deepEqual(cards, []);
});

test('an active app outside the installation gets no card, and its URL never reaches the browser', async (t) => {
  runner(A, 'activate', 'demo_module', '--url', 'https://demo.example.test');
  const { body, cards } = await launcher(t, A);
  assert.deepEqual(cards, []);
  const demo = body.apps.find((app: ConnectedApp) => app.key === 'demo_module');
  assert.deepEqual([demo.is_active, demo.url, demo.link_refused], [true, null, true]);
  assert.doesNotMatch(JSON.stringify(body), /demo\.example\.test/);
});

test('Access only: Stock registered, active and granted still gets no card', async (t) => {
  runner(A, 'register', 'tests/fixtures/modules/stock.sql');
  runner(A, 'activate', 'stock', '--url', B.app.NEXT_PUBLIC_STOCK_URL);
  const { body, cards } = await launcher(t, A);
  assert.ok(body.permissions.some((p: { app: string }) => p.app === 'stock'), 'the viewer holds stock.view');
  assert.deepEqual(cards, []);
  assert.equal(body.apps.find((app: ConnectedApp) => app.key === 'stock').url, null);
  assert.equal(getInstallation().stockEnabled, false);
  runner(A, 'deactivate', 'stock');
});

test('deactivation hides the card without changing authorization', async (t) => {
  runner(A, 'deactivate', 'demo_module');
  const { body, cards } = await launcher(t, A);
  assert.deepEqual(cards, []);
  assert.equal((await viewers.a!.client.rpc('user_has_permission',
    { p_app: 'demo_module', p_action: 'view', p_resource: 'widgets' })).data, true);
  assert.ok(body.permissions.some((p: { app: string }) => p.app === 'demo_module'));

  // Administrators still see the app, marked inactive and not installed, with its counts.
  t.mock.restoreAll();
  asUser(t, A, owners.a!.session);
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
  const { body, cards } = await launcher(t, A);
  const fallback = body.apps.find((app: ConnectedApp) => app.key === 'demo_module');
  assert.equal(fallback.is_active, false);
  assert.equal(fallback.url, null);
  assert.deepEqual(cards, []);
  assert.equal((await viewers.a!.client.rpc('user_has_permission',
    { p_app: 'demo_module', p_action: 'view', p_resource: 'widgets' })).data, true);

  runner(A, 'register', 'tests/fixtures/modules/demo.sql');
  assert.equal(ownerSql(A, `SELECT is_active || '|' || COALESCE(url, '') FROM public.connected_apps
    WHERE key = 'demo_module'`), 'false|');
  assert.equal(ownerSql(A, `SELECT count(*) FROM public.permissions WHERE app = 'demo_module'`), '3');
});

// ── Access and Stock (b) ───────────────────────────────────────────────────

test('Stock: registered but not activated gives no card', async (t) => {
  runner(B, 'register', 'tests/fixtures/modules/stock.sql');
  assert.equal(stockRow(B), 'false|');
  const { cards } = await launcher(t, B);
  assert.deepEqual(cards, []);
});

test('Stock: active without a URL is a card without a link', async (t) => {
  ownerSql(B, `SELECT private.access_set_app_active('stock', true);`);
  const { cards } = await launcher(t, B);
  assert.deepEqual(cards.map((c) => [c.app.key, c.href, c.unavailable]), [['stock', null, 'no-url']]);
});

test('Stock: active on the installation\'s own origin opens it', async (t) => {
  const url = B.app.NEXT_PUBLIC_STOCK_URL + '/inventory';
  runner(B, 'activate', 'stock', '--url', url);
  const { cards } = await launcher(t, B);
  assert.deepEqual(cards.map((c) => [c.app.key, c.href, c.unavailable, c.actions]),
    [['stock', url, null, ['view']]]);
});

for (const foreign of ['https://stock.evil.test', 'http://localhost:3002', 'http://127.0.0.1:3001', 'https://stock.app.rhinoautoglass.mx']) {
  test(`Stock: a foreign stored URL is refused (${foreign})`, async (t) => {
    ownerSql(B, `SELECT private.access_set_app_url('stock', '${foreign.replaceAll("'", "''")}');`);
    const { body, cards } = await launcher(t, B);
    assert.deepEqual(cards.map((c) => [c.app.key, c.href, c.unavailable]), [['stock', null, 'untrusted-url']]);
    assert.ok(!JSON.stringify(body).includes(new URL(foreign).host), 'the foreign URL reached the browser');
  });
}

test('Stock: deactivation hides the card; Stock\'s authorization is unchanged', async (t) => {
  runner(B, 'activate', 'stock', '--url', B.app.NEXT_PUBLIC_STOCK_URL);
  runner(B, 'deactivate', 'stock');
  const { cards } = await launcher(t, B);
  assert.deepEqual(cards, []);
  assert.equal((await viewers.b!.client.rpc('user_has_permission',
    { p_app: 'stock', p_action: 'view', p_resource: 'inventory' })).data, true);
});

test('a roleless user sees no card even with Stock active', async (t) => {
  runner(B, 'activate', 'stock', '--url', B.app.NEXT_PUBLIC_STOCK_URL);
  const account = await createAccount(B, 'launcher-roleless');
  const roleless = await signIn(B, account.email, account.password);
  t.mock.restoreAll();
  asUser(t, B, roleless.session);
  const body = await (await me(jsonRequest('/api/me/permissions'))).json();
  assert.equal(body.role, null);
  assert.deepEqual(body.permissions, []);
  assert.deepEqual(getLauncherApps(body.apps, body.permissions, getInstallation()), []);
  runner(B, 'deactivate', 'stock');
});
