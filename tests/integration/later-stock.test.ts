// Real integration (Phase 4B): Stock added to an installation that was set up
// with Access only (environment a), driven by the operator's runner
// (scripts/db/access-hosted.sh) and observed through Access's own routes. Then
// an administrator denies and restores inventory access through the Access API.
// Runs before launcher.test.ts and after isolation.test.ts, which need Stock
// registered later and not yet; it leaves Stock hidden.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { GET as me } from '@/app/api/me/permissions/route';
import { PUT as putRole } from '@/app/api/admin/users/[userId]/role/route';
import { GET as getOverrides, PUT as putOverrides } from '@/app/api/admin/users/[userId]/permissions/route';
import { getLauncherApps } from '@/app/lib/launcher/apps';
import { getInstallation } from '@/app/lib/installation';
import { asUser, createAccount, env, jsonRequest, ownerSql, params, roleId, sessionCookie, signIn, type Account, type Env } from './helpers';
import type { Session, SupabaseClient } from '@supabase/supabase-js';

const BEFORE = env('a');
const STOCK_URL = 'http://localhost:3001';
/** The card's link: the same address, as a URL. */
const STOCK_LINK = `${STOCK_URL}/`;
/** The same installation, rebuilt with Stock's address. */
const AFTER: Env = { ...BEFORE, app: { ...BEFORE.app, NEXT_PUBLIC_STOCK_URL: STOCK_URL } };

const dir = mkdtempSync(join(tmpdir(), 'access-later-stock-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const installation = (name: string, changes: Record<string, unknown>) => {
  const path = join(dir, name + '.json');
  writeFileSync(path, JSON.stringify({ project_ref: 'local-a', customer_id: 'local-a', product_name: 'Access',
    access_url: 'http://localhost:3000', redirect_urls: ['http://localhost:3000/auth/callback'], ...changes }));
  return path;
};
const accessOnly = installation('access-only', {});
const withStock = installation('with-stock', { stock_url: STOCK_URL,
  redirect_urls: ['http://localhost:3000/auth/callback', `${STOCK_URL}/auth/callback`] });

function hosted(config: string, command: string, ...args: string[]) {
  const write = !['readiness', 'status', 'verify'].includes(command);
  const r = spawnSync('bash', ['scripts/db/access-hosted.sh', command, ...args, '--config', config, ...(write ? ['--confirm', 'local-a'] : [])], {
    encoding: 'utf8',
    env: { ...process.env, ACCESS_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:57322/postgres' },
  });
  return { code: r.status, stdout: r.stdout, out: r.stdout + r.stderr };
}
function readiness(config: string) {
  const r = hosted(config, 'readiness');
  assert.ok(r.code === 0 || r.code === 3, r.out);
  const report = JSON.parse(r.stdout);
  assert.equal(report.ready, r.code === 0);
  return report;
}

type Signed = { session: Session; client: SupabaseClient };
let owner: Signed;
const accounts: Record<string, Account> = {};
const sessions: Record<string, Signed> = {};
let kept = '';

/** Every person, role, override and audit row, as one hash. */
const records = () => ownerSql(BEFORE, `SELECT count(*) || ' ' || md5(string_agg(x, E'\\n' ORDER BY x)) FROM (
  SELECT 'user ' || id || email || COALESCE(deleted_at::text, '') FROM auth.users UNION ALL
  SELECT 'role ' || r FROM public.user_roles r UNION ALL
  SELECT 'override ' || o FROM public.user_permissions o UNION ALL
  SELECT 'audit ' || a FROM public.audit_logs a) t(x)`);

async function call<T>(t: TestContext, e: Env, session: Session, handler: () => Promise<T>) {
  t.mock.restoreAll();
  asUser(t, e, session);
  try { return await handler(); } finally { t.mock.restoreAll(); }
}
async function home(t: TestContext, who: string, e: Env = AFTER) {
  return call(t, e, sessions[who].session, async () => {
    const response = await me(jsonRequest('/api/me/permissions'));
    assert.equal(response.status, 200);
    const body = await response.json();
    return { stock: body.permissions.filter((p: { app: string }) => p.app === 'stock').map((p: { action: string }) => p.action).sort(),
      cards: getLauncherApps(body.apps, body.permissions, getInstallation()).map((c) => [c.app.key, c.href]) };
  });
}
/** What Stock asks the database, with the person's own session. */
const mayView = async (who: string) => (await sessions[who].client.rpc('user_has_permission',
  { p_app: 'stock', p_action: 'view', p_resource: 'inventory' })).data;

async function override(t: TestContext, by: Signed, target: string, revokes: string[]) {
  return call(t, AFTER, by.session, async () => {
    const read = await getOverrides(jsonRequest('/x'), params(target));
    if (read.status !== 200) return read.status;
    const { revision } = await read.json();
    return (await putOverrides(jsonRequest('/x', 'PUT', { grants: [], revokes, revision, clear: revokes.length === 0 }), params(target))).status;
  });
}

test('setup: an Access-only installation in use, ready without Stock', async (t) => {
  owner = await signIn(BEFORE, BEFORE.ownerEmail, BEFORE.ownerPassword);
  for (const [label, role] of [['ls-viewer', 'viewer'], ['ls-admin', 'admin'], ['ls-peer', 'admin']] as const) {
    accounts[label] = await createAccount(BEFORE, label);
    const id = await roleId(owner.client, role);
    const status = await call(t, BEFORE, owner.session, async () =>
      (await putRole(jsonRequest('/x', 'PUT', { role_id: id }), params(accounts[label].id))).status);
    assert.equal(status, 200);
    sessions[label] = await signIn(BEFORE, accounts[label].email, accounts[label].password);
  }
  const report = readiness(accessOnly);
  assert.deepEqual(report.waiting, []);
  assert.equal(report.firstAdministrator, 'done');
  assert.deepEqual(Object.keys(report.apps), ['access']);
  assert.doesNotMatch(JSON.stringify(report), /@/, 'no person is named');
  kept = records();
});

test('Stock\'s address is known but its module is missing: not ready, and it cannot be shown', async (t) => {
  assert.deepEqual(readiness(withStock).waiting, ['stock-registration']);
  const early = hosted(withStock, 'activate', 'stock');
  assert.equal(early.code, 1);
  assert.match(early.out, /no registered permissions/);
  assert.deepEqual(await home(t, 'ls-viewer'), { stock: [], cards: [] });
  // Rebuilding with Stock's address signs nobody out: the cookie is Access's own.
  assert.equal(sessionCookie(AFTER), sessionCookie(BEFORE));
});

test('registered: authorized by role, still hidden, nothing lost', async (t) => {
  const r = hosted(withStock, 'register', 'tests/fixtures/modules/stock.sql');
  assert.equal(r.code, 0, r.out);
  assert.equal(records(), kept);
  const report = readiness(withStock);
  assert.deepEqual(report.waiting, ['stock-activation']);
  assert.deepEqual([report.apps.stock.active, report.apps.stock.url], [false, null]);
  assert.deepEqual(await home(t, 'ls-viewer'), { stock: ['view'], cards: [] });
  assert.equal(await mayView('ls-viewer'), true, 'visibility is not authorization');
});

test('activated on its exact address, and on no other', async (t) => {
  for (const foreign of ['http://localhost:3002', 'http://127.0.0.1:3001', `${STOCK_URL}/inventory`, 'https://stock.evil.test']) {
    const refused = hosted(withStock, 'activate', 'stock', '--url', foreign);
    assert.equal(refused.code, 1, foreign);
    assert.match(refused.out, /not this installation's address for stock/);
  }
  assert.match(hosted(accessOnly, 'activate', 'stock', '--url', STOCK_URL).out, /not an app of this installation/);
  assert.deepEqual(readiness(withStock).waiting, ['stock-activation']);

  assert.equal(hosted(withStock, 'activate', 'stock').code, 0);
  assert.deepEqual(readiness(withStock).waiting, []);
  assert.deepEqual((await home(t, 'ls-viewer')).cards, [['stock', STOCK_LINK]]);
  // A build that does not know Stock yet shows no card for it.
  assert.deepEqual((await home(t, 'ls-viewer', BEFORE)).cards, []);

  // A foreign address stored behind the runner's back is not ready and never linked.
  ownerSql(BEFORE, `SELECT private.access_set_app_url('stock', 'https://stock.evil.test')`);
  assert.deepEqual(readiness(withStock).waiting, ['stock-url']);
  assert.deepEqual((await home(t, 'ls-viewer')).cards, [['stock', null]]);
  assert.equal(hosted(withStock, 'activate', 'stock').code, 0);
  assert.deepEqual((await home(t, 'ls-viewer')).cards, [['stock', STOCK_LINK]]);
});

test('hidden and restored: the card changes, the authorization does not', async (t) => {
  assert.equal(hosted(withStock, 'deactivate', 'stock').code, 0);
  assert.deepEqual(readiness(withStock).waiting, ['stock-activation']);
  assert.deepEqual(await home(t, 'ls-viewer'), { stock: ['view'], cards: [] });
  assert.equal(await mayView('ls-viewer'), true);
  assert.equal(hosted(withStock, 'activate', 'stock').code, 0);
  assert.deepEqual((await home(t, 'ls-viewer')).cards, [['stock', STOCK_LINK]]);
  assert.equal(records(), kept, 'users, roles, overrides and audit records are as before Stock');
});

test('an administrator denies and restores inventory access of a lower-level account', async (t) => {
  const { data } = await owner.client.from('permissions').select('id, app, action, resource');
  const find = (app: string, action: string) => data!.find((p) => p.app === app && p.action === action)!.id as string;
  const view = find('stock', 'view');
  const viewer = accounts['ls-viewer'].id;

  // The role "admin" alone cannot change overrides; nobody changes themselves, a peer or a superior.
  assert.equal(await override(t, sessions['ls-admin'], viewer, [view]), 403);
  assert.equal(await mayView('ls-viewer'), true);
  const grant = await call(t, AFTER, owner.session, async () => {
    const { revision } = await (await getOverrides(jsonRequest('/x'), params(accounts['ls-admin'].id))).json();
    return putOverrides(jsonRequest('/x', 'PUT', { grants: [find('access', 'manage_permissions')], revokes: [], revision, clear: false }),
      params(accounts['ls-admin'].id));
  });
  assert.equal(grant.status, 200, await grant.text());
  for (const above of [accounts['ls-peer'].id, BEFORE.ownerId, accounts['ls-admin'].id]) {
    assert.equal(await override(t, sessions['ls-admin'], above, [view]), 403);
  }
  assert.equal(await mayView('ls-peer'), true);

  // Denied: the next request already sees it, without signing in again.
  assert.equal(await override(t, sessions['ls-admin'], viewer, [view]), 200);
  assert.equal(await mayView('ls-viewer'), false);
  assert.deepEqual(await home(t, 'ls-viewer'), { stock: [], cards: [] });
  assert.equal(readiness(withStock).ready, true, 'one person\'s denial is not the installation\'s state');

  // Restored.
  assert.equal(await override(t, sessions['ls-admin'], viewer, []), 200);
  assert.equal(await mayView('ls-viewer'), true);
  assert.deepEqual((await home(t, 'ls-viewer')).cards, [['stock', STOCK_LINK]]);

  // Both changes name who made them.
  assert.equal(ownerSql(BEFORE, `SELECT string_agg(action || ' ' || user_email, ',' ORDER BY created_at) FROM public.audit_logs
    WHERE resource_type = 'user_permission' AND resource_id = '${viewer}'`),
  ['create', 'delete'].map((action) => `${action} ${accounts['ls-admin'].email}`).join(','));
});

test('cleanup: Stock hidden again for the files that follow', () => {
  assert.equal(hosted(withStock, 'deactivate', 'stock').code, 0);
});
