import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import nextHeaders from 'next/headers';
import { NextRequest } from 'next/server';
import { GET as listUsers } from '@/app/api/admin/users/route';
import { POST as invite } from '@/app/api/admin/users/invite/route';
import { directoryPage } from '@/app/lib/users/directory';
import { PUT as password } from '@/app/api/admin/users/[userId]/password/route';
import { DELETE as remove } from '@/app/api/admin/users/[userId]/route';
import { GET as readOverrides, PUT as overrides } from '@/app/api/admin/users/[userId]/permissions/route';
import { updateUserPermissionsSchema } from '@/app/lib/validations/schemas';
import { CUSTOMER_C, CUSTOMER_T, PROJECT, RHINO_LEGACY, sessionCookieName, setEnv, withEnv } from './fixtures/installation';

// Rhino's explicit compatibility configuration unless a test says otherwise.
setEnv(RHINO_LEGACY);

const actor = '10000000-0000-4000-8000-000000000001';
const userId = '10000000-0000-4000-8000-000000000002';
const params = Promise.resolve({ userId });
const revision = 'f'.repeat(32);
const body = { password: 'test-only-password' };

function request(payload: unknown = body) {
  return new NextRequest('https://example.test/api/admin/users/' + userId, {
    method: 'PUT', body: JSON.stringify(payload),
  });
}

// Exercise both real Supabase clients with fake sessions and intercepted fetch.
// Any unexpected endpoint fails the test without reaching the network.
function fixture(t: TestContext, responses: Record<string, unknown>) {
  setEnv(PROJECT);
  const session = {
    access_token: 'test-access', refresh_token: 'test-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: actor },
  };
  t.mock.method(nextHeaders, 'headers', async () => new Headers());
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => [{ name: sessionCookieName(), value: JSON.stringify(session) }],
  }));
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    const key = (options.method ?? 'GET') + ' ' + path;
    calls.push(key);
    if (path === '/auth/v1/user') return Response.json({ id: actor });
    if (path === '/rest/v1/rpc/current_user_hierarchy_level' && !(key in responses)) return Response.json(80);
    if (path === '/rest/v1/rpc/user_has_permission') return Response.json(true);
    const value = responses[key];
    if (value === undefined) return Response.json({ code: 'timeout' }, { status: 500 });
    if (typeof value === 'function') return value(options, new URL(url));
    return Response.json(value);
  });
  return calls;
}

const levels = 'POST /rest/v1/rpc/access_target_levels';
const prepare = 'POST /rest/v1/rpc/prepare_user_removal';
const verify = 'POST /rest/v1/rpc/access_removal_complete';
const admin = '/auth/v1/admin/users/' + userId;

for (const [label, result, status] of [
  ['failed lookup', undefined, 500],
  ['missing target level', { requesterLevel: 80 }, 500],
  ['peer', { requesterLevel: 80, pendingRemoval: false, targetLevel: 80 }, 403],
  ['superior', { requesterLevel: 80, pendingRemoval: false, targetLevel: 100 }, 403],
] as const) {
  test(label + ' stops both Auth mutations', async (t) => {
    const calls = fixture(t, { [levels]: result });
    assert.equal((await password(request(), { params })).status, status);
    assert.equal((await remove(request(), { params })).status, status);
    assert.equal(calls.filter((key) => key === levels).length, 2);
    assert.ok(!calls.some((key) => key.includes('/admin/') || key === prepare));
  });
}

test('confirmed roleless account can receive a password and audit excludes secrets', async (t) => {
  let recorded: unknown;
  fixture(t, {
    [levels]: { requesterLevel: 80, pendingRemoval: false, targetLevel: 0 },
    ['GET ' + admin]: { id: userId },
    ['PUT ' + admin]: { id: userId },
    'POST /rest/v1/rpc/record_access_auth_event': (options: RequestInit) => {
      recorded = JSON.parse(String(options.body));
      return Response.json(null);
    },
  });
  const result = await password(request(), { params });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).auditRecorded, true);
  assert.deepEqual(recorded, {
    p_actor_id: actor, p_target_id: userId, p_event: 'password_set', p_email_was_confirmed: false,
  });
});

test('failed revocation leaves Auth untouched', async (t) => {
  const calls = fixture(t, { [levels]: { requesterLevel: 80, pendingRemoval: false, targetLevel: 10 } });
  assert.equal((await remove(request(), { params })).status, 500);
  assert.ok(calls.includes(prepare));
  assert.ok(!calls.includes('DELETE ' + admin));
});

for (const completed of [true, false]) {
  test('removal verifies completion = ' + completed, async (t) => {
    const calls = fixture(t, {
      [levels]: { requesterLevel: 80, pendingRemoval: true, targetLevel: 0 },
      [prepare]: true, [verify]: completed,
      ['DELETE ' + admin]: { id: userId },
    });
    assert.equal((await password(request(), { params })).status, 409);
    assert.equal((await remove(request(), { params })).status, completed ? 200 : 503);
    assert.deepEqual(calls.slice(-3), [prepare, 'DELETE ' + admin, verify]);
  });
}

test('replacement requires complete inputs and explicit clear', () => {
  const empty = { revision, grants: [], revokes: [] };
  for (const value of [{}, { revision, grants: [actor] }, empty,
    { ...empty, clear: true, denies: [] }, { ...empty, grants: [actor], revokes: [actor] }]) {
    assert.equal(updateUserPermissionsSchema.safeParse(value).success, false);
  }
  assert.ok(updateUserPermissionsSchema.safeParse({ ...empty, clear: true }).success);
});

test('invalid input cannot reach replacement and stale saves return a conflict', async (t) => {
  const rpc = 'POST /rest/v1/rpc/replace_user_permission_overrides';
  const calls = fixture(t, {
    [rpc]: () => Response.json({ code: '40001', message: 'changed' }, { status: 400 }),
  });
  assert.equal((await overrides(request({}), { params })).status, 400);
  assert.ok(!calls.includes(rpc));
  assert.equal((await overrides(request({ revision, grants: [actor], revokes: [] }), { params })).status, 409);
});

test('an incomplete override read never becomes an empty snapshot', async (t) => {
  fixture(t, {
    'POST /rest/v1/rpc/get_user_override_snapshot': {
      user_id: userId, role_id: null, role_permission_ids: [], revision,
    },
  });
  assert.equal((await readOverrides(request(), { params })).status, 500);
});

test('failed audit after Auth change is visible without requesting another password reset', async (t) => {
  fixture(t, {
    [levels]: { requesterLevel: 80, pendingRemoval: false, targetLevel: 10 },
    ['GET ' + admin]: { id: userId },
    ['PUT ' + admin]: { id: userId },
  });
  const res = await password(request(), { params });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true, auditRecorded: false });
});

const roleId = '20000000-0000-4000-8000-000000000001';
const inviteBody = { email: 'new@example.test', role_id: roleId };
const sendInvite = 'POST /auth/v1/invite';
const assignRole = 'POST /rest/v1/user_roles';

for (const [label, level, target, status] of [
  ['delegated manager', 60, 10, 403],
  ['peer role', 80, 80, 403],
  ['failed hierarchy check', undefined, 10, 500],
] as const) {
  test(label + ' stops invite before email delivery', async (t) => {
    const calls = fixture(t, {
      'GET /rest/v1/roles': { id: roleId, hierarchy_level: target },
      'POST /rest/v1/rpc/current_user_hierarchy_level': level,
    });
    assert.equal((await invite(request(inviteBody))).status, status);
    assert.ok(!calls.includes(sendInvite) && !calls.includes(assignRole));
  });
}

for (const success of [false, true]) {
  test('delivered invitation reports role assignment success = ' + success, async (t) => {
    const calls = fixture(t, {
      'GET /rest/v1/roles': { id: roleId, hierarchy_level: 10 },
      [sendInvite]: { id: userId },
      'POST /rest/v1/rpc/record_access_auth_event': null,
      [levels]: { requesterLevel: 80, pendingRemoval: false, targetLevel: 0 },
      [assignRole]: success ? null : undefined,
    });
    const response = await invite(request(inviteBody));
    assert.equal(response.status, success ? 200 : 502);
    const payload = await response.json();
    assert.equal(payload.user_id, userId);
    assert.equal(success ? payload.success : payload.invitationSent, true);
    assert.equal(calls.filter(key => key === sendInvite).length, 1);
    assert.ok(calls.includes(assignRole));
  });
}

// Where the invite link points comes from this installation's configuration.
// INVITE_APP_URL is honoured only for an enabled app of the same
// installation (Phase 2A): before, any https origin was accepted.
for (const [label, installation, inviteApp, expected] of [
  ['lands on this installation by default', CUSTOMER_T, undefined, 'https://access.customer.test/auth/callback'],
  ['lands on the installation\'s Stock when configured', CUSTOMER_T, 'https://stock.customer.test', 'https://stock.customer.test/auth/callback'],
  ['ignores a trailing slash', CUSTOMER_T, 'https://stock.customer.test/', 'https://stock.customer.test/auth/callback'],
  ['lands on Access only, without Stock', CUSTOMER_C, undefined, 'https://access.customer-c.test/auth/callback'],
  ['keeps Rhino\'s mapped Rhino Code target', { ...RHINO_LEGACY, NEXT_PUBLIC_SITE_URL: 'https://app.rhinoautoglass.mx' },
    'https://code.app.rhinoautoglass.mx', 'https://code.app.rhinoautoglass.mx/auth/callback'],
] as const) {
  test('invitation ' + label, async (t) => {
    withEnv(t, { ...installation, INVITE_APP_URL: inviteApp });
    let redirectTo: string | null = null;
    fixture(t, {
      'GET /rest/v1/roles': { id: roleId, hierarchy_level: 10 },
      [sendInvite]: (_: RequestInit, url: URL) => {
        redirectTo = url.searchParams.get('redirect_to');
        return Response.json({ id: userId });
      },
      'POST /rest/v1/rpc/record_access_auth_event': null,
      [levels]: { requesterLevel: 80, pendingRemoval: false, targetLevel: 0 },
      [assignRole]: null,
    });
    assert.equal((await invite(request(inviteBody))).status, 200);
    assert.equal(redirectTo, expected);
  });
}

for (const [installation, bad] of [
  ...['code.app.example.test', 'http://code.example.test', 'https://code.example.test/auth/callback',
    'https://code.example.test/?x=1', 'https://code.example.test/#x', 'https://user:pw@code.example.test',
    'https://stock.customer.test/auth/callback', 'https://user:pw@stock.customer.test',
    // Not an app of this installation: another customer's, Rhino's, or any other origin.
    'https://other.customer.test', 'https://code.app.rhinoautoglass.mx', 'https://stock.customer-c.test']
    .map((value) => [CUSTOMER_T, value] as const),
  // Stock is not part of an Access-only installation.
  [CUSTOMER_C, 'https://stock.customer.test'] as const,
  // Rhino: only its mapped apps that run the callback, never a loopback or the public site.
  [RHINO_LEGACY, 'http://localhost:3001'] as const,
  [RHINO_LEGACY, 'https://rhinoautoglass.mx'] as const,
  [RHINO_LEGACY, 'https://other.customer.test'] as const,
]) {
  test(`misconfigured INVITE_APP_URL sends no invitation: ${installation.NEXT_PUBLIC_CUSTOMER_ID} ${bad}`, async (t) => {
    withEnv(t, { ...installation, INVITE_APP_URL: bad });
    t.mock.method(console, 'error', () => {});
    const calls = fixture(t, { 'GET /rest/v1/roles': { id: roleId, hierarchy_level: 10 } });
    const response = await invite(request(inviteBody));
    assert.equal(response.status, 500);
    assert.ok(!calls.includes(sendInvite) && !calls.includes(assignRole));
  });
}

const listAuth = 'GET /auth/v1/admin/users';
const readRoles = 'GET /rest/v1/user_roles';
const pending = 'POST /rest/v1/rpc/pending_access_removals';
const firstPage = Array.from({ length: 100 }, (_, i) => ({
  id: '30000000-0000-4000-8000-' + String(i).padStart(12, '0'),
  email: i + '@example.test', deleted_at: i === 0 ? '2026-01-01' : null,
}));

test('directory includes page two, joins bounded roles and searches all active accounts', async (t) => {
  const pages: string[] = [];
  const filters: string[] = [];
  fixture(t, {
    [listAuth]: (_: RequestInit, url: URL) => {
      assert.equal(url.searchParams.get('per_page'), '100');
      const page = url.searchParams.get('page')!;
      pages.push(page);
      if (page === '1') {
        return Response.json({ users: firstPage }, {
          headers: { 'x-total-count': '101', link: '<https://example.test?page=2>; rel="next"' },
        });
      }
      return Response.json({ users: [{ id: userId, email: 'unique@example.test' }] });
    },
    [readRoles]: (_: RequestInit, url: URL) => {
      const filter = url.searchParams.get('user_id')!;
      filters.push(filter);
      return Response.json(filter.includes(userId) ? [{
        user_id: userId, role_id: roleId,
        roles: { name: 'editor', display_name: 'Editor', hierarchy_level: 60 },
      }] : []);
    },
    [pending]: (options: RequestInit) => {
      const ids = JSON.parse(String(options.body)).p_user_ids;
      return Response.json(ids.includes(userId) ? [userId] : []);
    },
  });
  const response = await listUsers(request());
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(pages, ['1', '2']);
  assert.equal(filters.length, 2);
  assert.ok(!filters[0].includes(firstPage[0].id) && !filters[0].includes(userId));
  assert.equal(filters[1], 'in.(' + userId + ')');
  assert.equal(data.length, 100);
  assert.equal(data.at(-1).status, 'removing');
  assert.equal(data.at(-1).role_id, roleId);
  assert.equal(directoryPage(data, '', 2).rows.at(-1)?.email, 'unique@example.test');
  assert.equal(directoryPage(data, ' UNIQUE ', 1).total, 1);
  assert.equal(directoryPage(data, 'Editor', 2).rows[0].email, 'unique@example.test');
  assert.equal(directoryPage(data, 'no role', 1).total, 99);
});

test('failed later Auth page never returns a partial directory', async (t) => {
  fixture(t, {
    [listAuth]: (_: RequestInit, url: URL) => url.searchParams.get('page') === '1'
      ? Response.json({ users: firstPage }) : Response.json({}, { status: 400 }),
    [readRoles]: [], [pending]: [],
  });
  const response = await listUsers(request());
  assert.equal(response.status, 502);
  assert.equal((await response.json()).data, undefined);
});

test('hidden assignments do not match a search for accounts with no role', () => {
  const users = [{ email: 'hidden@example.test', role_display_name: null, roleHidden: true }];
  assert.equal(directoryPage(users, 'No role', 1).total, 0);
  assert.equal(directoryPage(users, 'hidden@', 1).total, 1);
});

test('a truncated role query fails instead of disguising assigned users as roleless', async (t) => {
  fixture(t, {
    [listAuth]: { users: [{ id: userId, email: 'person@example.test' }] },
    [readRoles]: () => Response.json([], { headers: { 'content-range': '*/1' } }),
    [pending]: [],
  });
  assert.equal((await listUsers(request())).status, 502);
});
