import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import nextHeaders from 'next/headers';
import { NextRequest } from 'next/server';
import { PUT as password } from '@/app/api/admin/users/[userId]/password/route';
import { DELETE as remove } from '@/app/api/admin/users/[userId]/route';
import { GET as readOverrides, PUT as overrides } from '@/app/api/admin/users/[userId]/permissions/route';
import { updateUserPermissionsSchema } from '@/app/lib/validations/schemas';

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
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-test-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test-key';
  const session = {
    access_token: 'test-access', refresh_token: 'test-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: actor },
  };
  t.mock.method(nextHeaders, 'headers', async () => new Headers());
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => [{ name: 'sb-fixture-auth-token', value: JSON.stringify(session) }],
  }));
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    const key = (options.method ?? 'GET') + ' ' + path;
    calls.push(key);
    if (path === '/auth/v1/user') return Response.json({ id: actor });
    if (path === '/rest/v1/rpc/current_user_hierarchy_level') return Response.json(80);
    if (path === '/rest/v1/rpc/user_has_permission') return Response.json(true);
    const value = responses[key];
    if (value === undefined) return Response.json({ code: 'timeout' }, { status: 500 });
    if (typeof value === 'function') return value(options);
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
