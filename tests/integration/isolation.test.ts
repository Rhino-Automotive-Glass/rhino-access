// Real integration: two independently provisioned installations ("a" and
// "b"), each with its own Supabase Auth, signing keys and database. The same
// e-mail address exists in both. Everything here is an HTTP request to Auth or
// PostgREST, or a route handler running against one of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET as me } from '@/app/api/me/permissions/route';
import { PUT as putRole } from '@/app/api/admin/users/[userId]/role/route';
import { GET as getOverrides, PUT as putOverrides } from '@/app/api/admin/users/[userId]/permissions/route';
import { anonClient, asUser, createAccount, env, jsonRequest, params, roleId, runId, runner, signIn,
  userClient, type Account } from './helpers';
import type { Session, SupabaseClient } from '@supabase/supabase-js';

const A = env('a');
const B = env('b');
type Signed = { session: Session; client: SupabaseClient };
let ownerA: Signed;
let ownerB: Signed;
let sharedA: Account;
let sharedB: Account;

test('the same e-mail address is two unrelated identities', async () => {
  assert.equal(A.ownerEmail, B.ownerEmail);
  assert.notEqual(A.ownerId, B.ownerId);
  ownerA = await signIn(A, A.ownerEmail, A.ownerPassword);
  ownerB = await signIn(B, B.ownerEmail, B.ownerPassword);
  assert.equal(ownerA.session.user.email, ownerB.session.user.email);
  // Each installation's password works only there.
  const crossed = await anonClient(B).auth.signInWithPassword({ email: A.ownerEmail, password: A.ownerPassword });
  assert.ok(crossed.error, 'A password accepted by B');
  // Tokens are signed with different keys.
  const kid = (token: string) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).kid;
  assert.notEqual(kid(ownerA.session.access_token), kid(ownerB.session.access_token));
});

test("a session from one installation is rejected by the other's Auth and PostgREST", async () => {
  for (const [token, target] of [[ownerA.session.access_token, B], [ownerB.session.access_token, A]] as const) {
    const auth = await fetch(`${target.url}/auth/v1/user`, {
      headers: { apikey: target.anon, Authorization: `Bearer ${token}` },
    });
    assert.ok(auth.status === 401 || auth.status === 403, `Auth accepted a foreign token: ${auth.status}`);
    const rest = await fetch(`${target.url}/rest/v1/roles?select=name`, {
      headers: { apikey: target.anon, Authorization: `Bearer ${token}` },
    });
    assert.equal(rest.status, 401, `PostgREST accepted a foreign token: ${await rest.text()}`);
    const { data, error } = await userClient(target, token).rpc('get_my_permissions');
    assert.ok(error, `foreign token read permissions: ${JSON.stringify(data)}`);
  }
  // Service keys are installation-specific too.
  const service = await fetch(`${B.url}/rest/v1/rpc/pending_access_removals`, {
    method: 'POST', body: JSON.stringify({ p_user_ids: [] }),
    headers: { apikey: A.service, Authorization: `Bearer ${A.service}`, 'content-type': 'application/json' },
  });
  assert.equal(service.status, 401);
});

test("a route given one installation's session cookie against the other answers 401", async (t) => {
  asUser(t, B, ownerA.session);
  assert.equal((await me(jsonRequest('/api/me/permissions'))).status, 401);
  t.mock.restoreAll();
  asUser(t, A, ownerB.session);
  assert.equal((await me(jsonRequest('/api/me/permissions'))).status, 401);
});

test('one e-mail address, independent roles and overrides per installation', async (t) => {
  const email = `shared-${runId}@example.test`;
  sharedA = await createAccount(A, 'shared', email);
  sharedB = await createAccount(B, 'shared', email);
  assert.notEqual(sharedA.id, sharedB.id);

  asUser(t, A, ownerA.session);
  assert.equal((await putRole(jsonRequest('/x', 'PUT', { role_id: await roleId(ownerA.client, 'editor') }),
    params(sharedA.id))).status, 200);
  t.mock.restoreAll();
  asUser(t, B, ownerB.session);
  assert.equal((await putRole(jsonRequest('/x', 'PUT', { role_id: await roleId(ownerB.client, 'viewer') }),
    params(sharedB.id))).status, 200);
  const snapshot = await (await getOverrides(jsonRequest('/x'), params(sharedB.id))).json();
  const { data: audit } = await ownerB.client.from('permissions').select('id')
    .eq('app', 'access').eq('action', 'view_audit_logs').single();
  assert.equal((await putOverrides(jsonRequest('/x', 'PUT', {
    grants: [audit!.id], revokes: [], revision: snapshot.revision, clear: false,
  }), params(sharedB.id))).status, 200);

  const inA = await signIn(A, email, sharedA.password);
  const inB = await signIn(B, email, sharedB.password);
  assert.equal((await inA.client.rpc('current_user_hierarchy_level')).data, 60);
  assert.equal((await inB.client.rpc('current_user_hierarchy_level')).data, 10);
  const permsA = (await inA.client.rpc('get_my_permissions')).data as { app: string; action: string }[];
  const permsB = (await inB.client.rpc('get_my_permissions')).data as { app: string; action: string }[];
  assert.ok(!permsA.some((p) => p.action === 'view_audit_logs'), 'override leaked from B to A');
  assert.ok(permsB.some((p) => p.action === 'view_audit_logs'));
  // B's administrator cannot see A's user in any way.
  const { data: rolesB } = await ownerB.client.from('user_roles').select('user_id');
  assert.ok(!(rolesB ?? []).some((row) => row.user_id === sharedA.id || row.user_id === A.ownerId));
});

test('registrations are per installation', async () => {
  runner(B, 'register', 'tests/fixtures/modules/stock.sql');
  const appsA = (await ownerA.client.from('connected_apps').select('key')).data!.map((r) => r.key);
  const appsB = (await ownerB.client.from('connected_apps').select('key')).data!.map((r) => r.key);
  assert.ok(appsB.includes('stock'));
  assert.ok(!appsA.includes('stock'));
  const stockA = await ownerA.client.from('permissions').select('id').eq('app', 'stock');
  assert.deepEqual(stockA.data, []);
});

test("each installation's audit log holds only its own events", async () => {
  const idsA = new Set([A.ownerId, sharedA.id]);
  const { data, error } = await ownerB.client.rpc('search_access_audit', { p_query: null, p_limit: 200, p_offset: 0 });
  assert.equal(error, null);
  const rows = data as { user_id: string | null; resource_id: string | null }[];
  assert.ok(rows.length > 0);
  assert.ok(rows.every((row) => !idsA.has(row.user_id ?? '') && !idsA.has(row.resource_id ?? '')));
});
