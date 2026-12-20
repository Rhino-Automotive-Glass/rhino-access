// Real integration: Supabase Auth + PostgREST of the disposable environment
// "a", and the Access route handlers running in-process against it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET as me } from '@/app/api/me/permissions/route';
import { PUT as putRole } from '@/app/api/admin/users/[userId]/role/route';
import { GET as getOverrides, PUT as putOverrides } from '@/app/api/admin/users/[userId]/permissions/route';
import { DELETE as removeUser } from '@/app/api/admin/users/[userId]/route';
import { GET as audit } from '@/app/api/admin/audit/route';
import {
  anonClient, asUser, createAccount, env, jsonRequest, ownerSql, params, roleId, runner, signIn,
  type Account,
} from './helpers';
import type { Session, SupabaseClient } from '@supabase/supabase-js';

const A = env('a');
let owner: { session: Session; client: SupabaseClient };
const accounts: Record<string, Account> = {};
const sessions: Record<string, { session: Session; client: SupabaseClient }> = {};
const roles: Record<string, string> = {};

test('setup: the first administrator signs in; test identities come from Supabase Auth', async () => {
  owner = await signIn(A, A.ownerEmail, A.ownerPassword);
  for (const name of ['super_admin', 'admin', 'editor', 'viewer']) roles[name] = await roleId(owner.client, name);
  for (const label of ['admin2', 'admin3', 'editor', 'viewer', 'norole']) {
    accounts[label] = await createAccount(A, label);
    sessions[label] = await signIn(A, accounts[label].email, accounts[label].password);
  }
});

test('bootstrap: exactly one assignment, attributable, and closed afterwards', async () => {
  const rows = ownerSql(A, `SELECT ur.user_id || '|' || r.name || '|' || COALESCE(ur.assigned_by::text, 'none')
    FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id`);
  assert.equal(rows, `${A.ownerId}|super_admin|none`);
  assert.equal(ownerSql(A, `SELECT count(*) FROM public.audit_logs WHERE resource_type = 'first_administrator'
    AND resource_id = '${A.ownerId}' AND user_email = 'system:first-administrator' AND server_recorded`), '1');
  // A second bootstrap through the trusted path is refused, for anyone.
  assert.throws(() => runner(A, 'first-admin', '--email', accounts.norole.email, '--user-id', accounts.norole.id),
    /administrator already exists/);
  // The procedure is not reachable through the API, signed in or not.
  for (const client of [anonClient(A), sessions.norole.client, owner.client]) {
    const { error } = await client.rpc('access_bootstrap_first_administrator',
      { p_email: accounts.norole.email, p_user_id: accounts.norole.id });
    assert.ok(error, 'bootstrap reachable through PostgREST');
  }
  assert.equal(ownerSql(A, 'SELECT count(*) FROM public.user_roles'), '1');
});

test('anon reaches no Access table or function', async () => {
  const anon = anonClient(A);
  for (const table of ['roles', 'permissions', 'role_permissions', 'user_roles', 'user_permissions',
    'connected_apps', 'audit_logs']) {
    const { data, error } = await anon.from(table).select('*').limit(1);
    assert.equal(error?.code, '42501', `anon read ${table}: ${JSON.stringify(data ?? error)}`);
  }
  for (const [fn, args] of [['user_has_permission', { p_app: 'access', p_action: 'manage_users', p_resource: null }],
    ['get_my_permissions', {}], ['current_user_hierarchy_level', {}], ['search_access_audit', { p_query: null, p_limit: 1, p_offset: 0 }]] as const) {
    const { error } = await anon.rpc(fn, args);
    assert.equal(error?.code, '42501', `anon executed ${fn}: ${JSON.stringify(error)}`);
  }
  const { error } = await anon.from('user_roles').insert({ user_id: accounts.norole.id, role_id: roles.super_admin });
  assert.equal(error?.code, '42501');
});

test('roles are assigned through the route by an administrator; the hierarchy holds', async (t) => {
  asUser(t, A, owner.session);
  for (const [label, role] of [['admin2', 'admin'], ['admin3', 'admin'], ['viewer', 'viewer']] as const) {
    const response = await putRole(jsonRequest(`/api/admin/users/${accounts[label].id}/role`, 'PUT',
      { role_id: roles[role] }), params(accounts[label].id));
    assert.equal(response.status, 200, `${label}: ${await response.text()}`);
  }
  // Self-change refused even for the top administrator.
  assert.equal((await putRole(jsonRequest('/x', 'PUT', { role_id: roles.admin }), params(A.ownerId))).status, 403);
});

test('an admin assigns below their level only', async (t) => {
  asUser(t, A, sessions.admin2.session);
  const call = (target: string, role: string) =>
    putRole(jsonRequest('/x', 'PUT', { role_id: roles[role] }), params(target));
  assert.equal((await call(accounts.editor.id, 'editor')).status, 200);
  assert.equal((await call(accounts.norole.id, 'super_admin')).status, 403, 'assigned a role above own level');
  assert.equal((await call(accounts.norole.id, 'admin')).status, 403, 'assigned own level');
  assert.equal((await call(accounts.admin3.id, 'viewer')).status, 403, 'changed a peer');
  assert.equal((await call(A.ownerId, 'viewer')).status, 403, 'changed a superior');
  assert.equal((await call(accounts.admin2.id, 'editor')).status, 403, 'changed own role');
  const { data } = await sessions.norole.client.from('user_roles').select('role_id');
  assert.deepEqual(data, [], 'norole must still have no role');
});

test('no role and viewer differ: level 0 vs 10, both without permissions on an Access-only installation', async (t) => {
  asUser(t, A, sessions.norole.session);
  const none = await (await me(jsonRequest('/api/me/permissions'))).json();
  assert.equal(none.role, null);
  assert.deepEqual(none.permissions, []);
  assert.equal((await sessions.norole.client.rpc('current_user_hierarchy_level')).data, 0);

  t.mock.restoreAll();
  asUser(t, A, sessions.viewer.session);
  const viewer = await (await me(jsonRequest('/api/me/permissions'))).json();
  assert.equal(viewer.role?.name, 'viewer');
  assert.equal(viewer.role?.hierarchy_level, 10);
  assert.deepEqual(viewer.permissions, []);
  assert.equal((await sessions.viewer.client.rpc('current_user_hierarchy_level')).data, 10);
  assert.deepEqual(viewer.apps.map((app: { key: string }) => app.key), ['access']);
});

test('nobody promotes themselves through PostgREST', async () => {
  const insert = await sessions.norole.client.from('user_roles')
    .insert({ user_id: accounts.norole.id, role_id: roles.super_admin });
  assert.equal(insert.error?.code, '42501');
  const update = await sessions.viewer.client.from('user_roles')
    .update({ role_id: roles.super_admin }).eq('user_id', accounts.viewer.id).select();
  assert.ok(update.error || (update.data ?? []).length === 0);
  const editorUpdate = await sessions.editor.client.from('user_roles')
    .update({ role_id: roles.admin }).eq('user_id', accounts.editor.id).select();
  assert.ok(editorUpdate.error || (editorUpdate.data ?? []).length === 0);
  assert.equal(ownerSql(A, `SELECT r.name FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = '${accounts.viewer.id}'`), 'viewer');
  assert.equal(ownerSql(A, `SELECT r.name FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = '${accounts.editor.id}'`), 'editor');
  const { data: anyPermission } = await owner.client.from('permissions').select('id').limit(1).single();
  const override = await sessions.editor.client.from('user_permissions')
    .insert({ user_id: accounts.editor.id, permission_id: anyPermission!.id, granted: true });
  assert.equal(override.error?.code, '42501');
});

test('overrides: grants beyond the role, denials that win, stale saves refused', async (t) => {
  const { data: perms } = await owner.client.from('permissions').select('id, app, action');
  const id = (action: string) => perms!.find((p) => p.app === 'access' && p.action === action)!.id as string;

  // admin2 holds manage_users but not manage_permissions.
  asUser(t, A, sessions.admin2.session);
  assert.equal((await getOverrides(jsonRequest('/x'), params(accounts.editor.id))).status, 403);

  t.mock.restoreAll();
  asUser(t, A, owner.session);
  const editorSnapshot = await (await getOverrides(jsonRequest('/x'), params(accounts.editor.id))).json();
  let response = await putOverrides(jsonRequest('/x', 'PUT', {
    grants: [id('view_audit_logs')], revokes: [], revision: editorSnapshot.revision, clear: false,
  }), params(accounts.editor.id));
  assert.equal(response.status, 200, await response.text());
  // The same revision again is stale.
  response = await putOverrides(jsonRequest('/x', 'PUT', {
    grants: [], revokes: [], revision: editorSnapshot.revision, clear: true,
  }), params(accounts.editor.id));
  assert.equal(response.status, 409);

  const adminSnapshot = await (await getOverrides(jsonRequest('/x'), params(accounts.admin2.id))).json();
  response = await putOverrides(jsonRequest('/x', 'PUT', {
    grants: [], revokes: [id('manage_users')], revision: adminSnapshot.revision, clear: false,
  }), params(accounts.admin2.id));
  assert.equal(response.status, 200, await response.text());

  // The editor can now read the audit log; admin2 lost user management.
  t.mock.restoreAll();
  asUser(t, A, sessions.editor.session);
  assert.equal((await audit(jsonRequest('/api/admin/audit'))).status, 200);
  t.mock.restoreAll();
  asUser(t, A, sessions.admin2.session);
  assert.equal((await putRole(jsonRequest('/x', 'PUT', { role_id: roles.viewer }), params(accounts.editor.id))).status, 403);
  const adminPerms = (await sessions.admin2.client.rpc('get_my_permissions')).data as { action: string }[];
  assert.ok(!adminPerms.some((p) => p.action === 'manage_users'), 'deny must win over the role');
  assert.equal((await sessions.admin2.client.rpc('user_has_permission',
    { p_app: 'access', p_action: 'manage_users', p_resource: null })).data, false);
});

test('unauthorized mutations are refused at the route and in the database', async (t) => {
  asUser(t, A, sessions.editor.session);
  assert.equal((await removeUser(jsonRequest('/x', 'DELETE'), params(accounts.viewer.id))).status, 403);
  assert.equal((await putRole(jsonRequest('/x', 'PUT', { role_id: roles.viewer }), params(accounts.norole.id))).status, 403);
  for (const [fn, args] of [
    ['record_access_auth_event', { p_actor_id: accounts.editor.id, p_target_id: accounts.viewer.id, p_event: 'invite', p_requested_role: null, p_email_was_confirmed: null }],
    ['access_removal_complete', { p_user_id: accounts.viewer.id }],
    ['prepare_user_removal', { p_user_id: accounts.viewer.id }],
  ] as const) {
    const { error } = await sessions.editor.client.rpc(fn, args);
    assert.equal(error?.code, '42501', `editor executed ${fn}: ${JSON.stringify(error)}`);
  }
  const auditWrite = await sessions.editor.client.from('audit_logs')
    .insert({ user_email: 'forged@example.test', action: 'create', resource_type: 'user' });
  assert.equal(auditWrite.error?.code, '42501');
});

test('audit rows name the real actor of every change', async (t) => {
  asUser(t, A, owner.session);
  const body = await (await audit(jsonRequest('/api/admin/audit?limit=200'))).json();
  const rows = body.data as { user_id: string | null; user_email: string; resource_type: string;
    resource_id: string; server_recorded: boolean }[];
  const by = (resource: string, type = 'user_role') => rows.filter((r) => r.resource_id === resource && r.resource_type === type);
  assert.equal(by(accounts.admin2.id)[0]?.user_id, A.ownerId);
  assert.equal(by(accounts.editor.id).at(-1)?.user_email, accounts.admin2.email);
  assert.ok(by(accounts.admin2.id, 'user_permission').some((r) => r.user_id === A.ownerId));
  assert.ok(rows.some((r) => r.resource_type === 'first_administrator' && r.resource_id === A.ownerId));
  assert.ok(rows.every((r) => r.server_recorded));
});

test('removal revokes access, then soft-deletes the account', async (t) => {
  asUser(t, A, owner.session);
  const response = await removeUser(jsonRequest('/x', 'DELETE'), params(accounts.viewer.id));
  assert.equal(response.status, 200, await response.text());
  assert.equal(ownerSql(A, `SELECT count(*) FROM public.user_roles WHERE user_id = '${accounts.viewer.id}'`), '0');
  assert.equal(ownerSql(A, `SELECT deleted_at IS NOT NULL FROM auth.users WHERE id = '${accounts.viewer.id}'`), 't');
  const again = await anonClient(A).auth.signInWithPassword({ email: accounts.viewer.email, password: accounts.viewer.password });
  assert.ok(again.error, 'a removed user signed in');
});
