// Real integration: an admin invite on a standalone installation, from the
// email Auth delivers (Mailpit) through this app's /auth/callback to a
// chosen password. The stack loads supabase/auth-templates, the same
// templates access-hosted.sh applies to hosted projects.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { POST as invite } from '@/app/api/admin/users/invite/route';
import { GET as callback } from '@/app/auth/callback/route';
import { GET as me } from '@/app/api/me/permissions/route';
import { createClient } from '@/app/lib/supabase/server';
import { adminClient, anonClient, asUser, browser, env, jsonRequest, mailTo, ownerSql, roleId, runId, sessionCookie, signIn } from './helpers';
import { randomBytes } from 'node:crypto';

const A = env('a');

test('invite: the link lands on this installation and the invitee chooses a password here', async (t) => {
  const owner = await signIn(A, A.ownerEmail, A.ownerPassword);
  const viewer = await roleId(owner.client, 'viewer');
  const email = `invitee-${runId}@example.test`;

  asUser(t, A, owner.session);
  const sent = await invite(jsonRequest('/api/admin/users/invite', 'POST', { email, role_id: viewer }));
  assert.equal(sent.status, 200, JSON.stringify(await sent.clone().json()));

  // The email: the repository's template, this installation's callback.
  const message = await mailTo(A, email);
  assert.equal(message.Subject, 'Invitación a Access');
  const href = String(message.HTML).match(/href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
  assert.ok(href, 'the email has a link');
  const link = new URL(href);
  assert.equal(link.origin + link.pathname, 'http://localhost:3000/auth/callback');
  assert.equal(link.searchParams.get('type'), 'invite');
  assert.ok(link.searchParams.get('token_hash'));
  assert.doesNotMatch(String(message.HTML), /rhinoautoglass|vercel\.app/);

  // Following it: the callback verifies the token, signs the invitee in and
  // sends them to choose a password.
  t.mock.restoreAll();
  const jar = browser(t, A);
  const response = await callback(new NextRequest(link));
  assert.ok([302, 303, 307].includes(response.status), `callback answered ${response.status}`);
  assert.equal(new URL(response.headers.get('location')!).pathname, '/reset-password');
  // The installation's own session cookie (Phase 2: named after the customer and its site).
  assert.ok([...jar.keys()].some((name) => name.startsWith(sessionCookie(A))), 'session cookie set');
  assert.match(sessionCookie(A), /^sb-local-a-[0-9a-f]{8}-auth-token$/);
  // The set-password cookie that lets this session open /reset-password.
  assert.match(response.headers.get('set-cookie') ?? '', /sb-local-a-[0-9a-f]{8}-set-password=[^;]+;.*HttpOnly/i);

  // /reset-password: the signed-in invitee sets a password with that session.
  const password = randomBytes(18).toString('base64');
  const { error } = await (await createClient()).auth.updateUser({ password });
  assert.equal(error, null);

  // The invitee can now sign in with it and holds the invited role.
  const invitee = await signIn(A, email, password);
  t.mock.restoreAll();
  asUser(t, A, invitee.session);
  const mine = await (await me(jsonRequest('/api/me/permissions'))).json();
  assert.equal(mine.role?.name, 'viewer');

  // The token works once.
  t.mock.restoreAll();
  browser(t, A);
  const again = await callback(new NextRequest(link));
  assert.match(new URL(again.headers.get('location')!).pathname + new URL(again.headers.get('location')!).search,
    /^\/login\?error=/);
});

const linkIn = (message: { HTML: string }) =>
  new URL(String(message.HTML).match(/href="([^"]+)"/)![1].replaceAll('&amp;', '&'));

// Why the first administrator is created, not invited, and why Access sends
// every other invitation (docs/platform/first-administrator.md).
test('an invitation sent outside Access, as the dashboard does, never reaches the callback', async () => {
  const email = `dashboard-${runId}@example.test`;
  const { error } = await adminClient(A).auth.admin.inviteUserByEmail(email); // no redirectTo
  assert.equal(error, null);
  const link = linkIn(await mailTo(A, email));
  assert.equal(link.origin, A.origin);
  assert.notEqual(link.pathname, '/auth/callback');
});

test('the first administrator\'s path: a confirmed account nobody knows the password of, then "forgot password"', async (t) => {
  const email = `first-${runId}@example.test`;
  const created = await adminClient(A).auth.admin.createUser({ email, password: randomBytes(24).toString('base64'), email_confirm: true });
  assert.equal(created.error, null);
  const asked = await anonClient(A).auth.resetPasswordForEmail(email, { redirectTo: `${A.origin}/auth/callback` });
  assert.equal(asked.error, null);
  const link = linkIn(await mailTo(A, email));
  assert.equal(link.origin + link.pathname, `${A.origin}/auth/callback`);
  browser(t, A);
  const opened = await callback(new NextRequest(link));
  assert.equal(new URL(opened.headers.get('location')!).pathname, '/reset-password');
  const password = randomBytes(18).toString('base64');
  assert.equal((await (await createClient()).auth.updateUser({ password })).error, null);
  await signIn(A, email, password);
});

test('a link asked for with a foreign address goes to this installation, never there', async () => {
  const email = `foreign-${runId}@example.test`;
  await adminClient(A).auth.admin.createUser({ email, password: randomBytes(24).toString('base64'), email_confirm: true });
  // Another customer's app, look-alikes and a private address. (Besides the
  // allowlist, Auth accepts the Site URL's own host on any port or path, and
  // loopback addresses: on a hosted installation that host is Access alone.)
  for (const redirectTo of ['https://access.customer-b.example/auth/callback', 'http://localhost.evil.test/auth/callback',
    'http://localhost:3000.evil.test/auth/callback', 'http://localhost:3000@evil.test/auth/callback', 'http://10.0.0.5/auth/callback']) {
    ownerSql(A, `UPDATE auth.users SET recovery_sent_at = NULL WHERE email = '${email}'`); // skip the resend pause
    const since = Date.now() - 500;
    const { error } = await anonClient(A).auth.resetPasswordForEmail(email, { redirectTo });
    assert.equal(error, null);
    const message = await mailTo(A, email, since);
    assert.equal(linkIn(message).origin, A.origin, redirectTo);
    assert.doesNotMatch(String(message.HTML), /customer-b|evil|10\.0\.0\.5/);
    await fetch(`${A.mail}/api/v1/messages`, { method: 'DELETE', body: JSON.stringify({ IDs: [message.ID] }), headers: { 'content-type': 'application/json' } });
  }
});

test('sign-up is closed in Auth itself, and an account never brings a role', async () => {
  const email = `self-${runId}@example.test`;
  const { data, error } = await anonClient(A).auth.signUp({ email, password: randomBytes(18).toString('base64') });
  assert.equal(error?.code, 'signup_disabled');
  assert.equal(data.user, null);
  assert.equal(ownerSql(A, `SELECT count(*) FROM auth.users WHERE email = '${email}'`), '0');
  assert.equal(ownerSql(A, `SELECT count(*) FROM public.user_roles ur JOIN auth.users u ON u.id = ur.user_id
    WHERE u.email IN ('dashboard-${runId}@example.test', 'first-${runId}@example.test')`), '0');
});
