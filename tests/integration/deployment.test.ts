// Real integration (Phase 2A): the deployment identity of two installations
// against their own Auth, PostgREST and mail catcher. "a" is Access only,
// "b" is Access and Stock; both run Access on http://localhost:3000 with
// different customer IDs, so the cookie names, the projects and the trusted
// app origins are all that tell them apart. Mocked: only Next's request
// context (cookies and headers), as in the other integration files.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { GET as callback } from '@/app/auth/callback/route';
import { GET as me } from '@/app/api/me/permissions/route';
import { POST as signOutRoute } from '@/app/api/auth/signout/route';
import { POST as invite } from '@/app/api/admin/users/invite/route';
import { createClient } from '@/app/lib/supabase/server';
import { getInviteRedirectUrl } from '@/app/lib/auth/siteUrl';
import {
  adminClient, anonClient, asUser, browser, createAccount, env, jsonRequest, mailTo, ownerSql, roleId, runId,
  sessionCookie, signIn, actAs, type Env,
} from './helpers';
import type { Session, SupabaseClient } from '@supabase/supabase-js';

const A = env('a');
const B = env('b');
type Signed = { session: Session; client: SupabaseClient };
let ownerA: Signed;
let ownerB: Signed;

function linkIn(message: { HTML: string }) {
  const href = String(message.HTML).match(/href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
  assert.ok(href, 'the email has a link');
  return new URL(href);
}

function location(response: Response) {
  const value = response.headers.get('location');
  assert.ok(value, `no redirect (status ${response.status})`);
  const url = new URL(value);
  return url.pathname + url.search;
}

/** Sends a recovery email the way ForgotPasswordScreen does for this installation. */
async function requestRecovery(e: Env, email: string) {
  const since = Date.now() - 1000;
  actAs(e);
  const { error } = await anonClient(e).auth.resetPasswordForEmail(email, { redirectTo: getInviteRedirectUrl() });
  assert.equal(error, null);
  return linkIn(await mailTo(e, email, since));
}

/** Calls `handler` as a browser on `e`'s Access with `jar`, then restores the mocks. */
async function inBrowser<T>(t: TestContext, e: Env, jar: Map<string, string>, handler: () => Promise<T>, host?: string) {
  t.mock.restoreAll();
  browser(t, e, jar, host);
  try { return await handler(); } finally { t.mock.restoreAll(); }
}

test('setup: both owners sign in; the identities differ only where they must', async () => {
  ownerA = await signIn(A, A.ownerEmail, A.ownerPassword);
  ownerB = await signIn(B, B.ownerEmail, B.ownerPassword);
  assert.equal(A.origin, B.origin);
  assert.notEqual(sessionCookie(A), sessionCookie(B));
  assert.equal(actAs(A).stockEnabled, false);
  assert.deepEqual(actAs(B).apps, { access: 'http://localhost:3000', stock: 'http://localhost:3001' });
});

test('recovery: a real password setup, which no other host or installation can consume', async (t) => {
  const account = await createAccount(B, 'recover');
  const link = await requestRecovery(B, account.email);
  assert.equal(link.origin + link.pathname, 'http://localhost:3000/auth/callback');
  assert.equal(link.searchParams.get('type'), 'recovery');

  // 1. Opened on another app of the same installation (Stock's host): refused
  //    before Supabase is called, so the token stays unused.
  const jar = new Map<string, string>();
  const stockHost = new URL(B.app.NEXT_PUBLIC_STOCK_URL).host;
  const wrongHost = new URL(link); wrongHost.host = stockHost;
  const refused = await inBrowser(t, B, jar, () => callback(new NextRequest(wrongHost, { headers: { host: stockHost } })), stockHost);
  assert.equal(refused.status, 400);
  assert.equal(await refused.text(), 'Esta dirección no corresponde a esta aplicación.');
  assert.equal(jar.size, 0);

  // 2. Opened by the other installation's Access (same origin, other
  //    project): its Auth does not know the token; nothing is signed in.
  const foreign = await inBrowser(t, A, jar, () => callback(new NextRequest(link)));
  assert.equal(location(foreign), '/login?error=link_invalid');
  assert.equal(jar.size, 0);

  // 3. Opened on its own Access: signed in, sent to choose a password.
  const opened = await inBrowser(t, B, jar, () => callback(new NextRequest(link)));
  assert.equal(location(opened), '/reset-password');
  assert.match(opened.headers.get('set-cookie') ?? '', new RegExp(`^${sessionCookie(B).replace('-auth-token', '')}-set-password=`));
  assert.ok([...jar.keys()].every((name) => name.startsWith(sessionCookie(B))), [...jar.keys()].join());

  // The other installation ignores this browser's session, under any name.
  const ignored = await inBrowser(t, A, jar, () => me(jsonRequest('/api/me/permissions')));
  assert.equal(ignored.status, 401);
  const renamed = new Map([...jar].map(([k, v]) => [k.replace(sessionCookie(B), sessionCookie(A)), v]));
  const forged = await inBrowser(t, A, renamed, () => me(jsonRequest('/api/me/permissions')));
  assert.equal(forged.status, 401, 'a foreign session was accepted under this installation\'s cookie name');

  // /reset-password: the new password, set with this session.
  const password = randomBytes(18).toString('base64');
  const updated = await inBrowser(t, B, jar, async () => (await createClient()).auth.updateUser({ password }));
  assert.equal(updated.error, null);
  await signIn(B, account.email, password);
  assert.ok((await anonClient(A).auth.signInWithPassword({ email: account.email, password })).error);

  // 4. The link works once.
  const again = await inBrowser(t, B, new Map(), () => callback(new NextRequest(link)));
  assert.equal(location(again), '/login?error=link_invalid');
});

test('recovery: an expired link is refused and signs nobody in', async (t) => {
  const account = await createAccount(A, 'expired');
  const link = await requestRecovery(A, account.email);
  // Auth's link lifetime is an hour: age this request past it.
  ownerSql(A, `UPDATE auth.users SET recovery_sent_at = now() - interval '2 hours' WHERE id = '${account.id}'`);
  const jar = new Map<string, string>();
  const response = await inBrowser(t, A, jar, () => callback(new NextRequest(link)));
  assert.equal(location(response), '/login?error=link_invalid');
  assert.equal(jar.size, 0);
});

test('sign-out ends only this browser\'s session and clears its cookie', async (t) => {
  const account = await createAccount(B, 'logout');
  const other = await signIn(B, account.email, account.password);
  const jar = new Map<string, string>();
  const signedIn = await inBrowser(t, B, jar, async () =>
    (await createClient()).auth.signInWithPassword({ email: account.email, password: account.password }));
  assert.equal(signedIn.error, null);
  assert.ok(jar.size > 0);
  assert.equal((await inBrowser(t, B, jar, () => me(jsonRequest('/api/me/permissions')))).status, 200);

  const out = await inBrowser(t, B, jar, () => signOutRoute());
  assert.equal(out.status, 200);
  assert.equal(jar.size, 0, 'session cookie left behind');
  assert.equal((await inBrowser(t, B, jar, () => me(jsonRequest('/api/me/permissions')))).status, 401);
  // The signed-out session cannot refresh; the user's other session can (scope "local").
  const stale = await anonClient(B).auth.refreshSession({ refresh_token: signedIn.data.session!.refresh_token });
  assert.ok(stale.error, 'the signed-out refresh token still works');
  const kept = await anonClient(B).auth.refreshSession({ refresh_token: other.session.refresh_token });
  assert.equal(kept.error, null);
});

test('invite to Stock: the link lands on the installation\'s Stock, configured explicitly', async (t) => {
  asUser(t, B, ownerB.session);
  actAs(B, { INVITE_APP_URL: B.app.NEXT_PUBLIC_STOCK_URL });
  const email = `stock-invitee-${runId}@example.test`;
  const since = Date.now() - 1000;
  const sent = await invite(jsonRequest('/api/admin/users/invite', 'POST',
    { email, role_id: await roleId(ownerB.client, 'viewer') }));
  assert.equal(sent.status, 200, JSON.stringify(await sent.clone().json()));
  const link = linkIn(await mailTo(B, email, since));
  assert.equal(link.origin + link.pathname, 'http://localhost:3001/auth/callback');
  assert.equal(link.searchParams.get('type'), 'invite');
  actAs(B);
});

for (const [label, e, target] of [
  ['another installation\'s Stock', B, 'http://localhost:3002'],
  ['a foreign origin', B, 'https://stock.evil.test'],
  ['Stock on an Access-only installation', A, 'http://localhost:3001'],
  ['an address with a path', B, 'http://localhost:3001/auth/callback'],
] as const) {
  test(`invite refused before any mail or account: ${label}`, async (t) => {
    asUser(t, e, e === A ? ownerA.session : ownerB.session);
    actAs(e, { INVITE_APP_URL: target });
    t.mock.method(console, 'error', () => {});
    const email = `refused-${randomBytes(3).toString('hex')}-${runId}@example.test`;
    const owner = e === A ? ownerA : ownerB;
    const sent = await invite(jsonRequest('/api/admin/users/invite', 'POST',
      { email, role_id: await roleId(owner.client, 'viewer') }));
    assert.equal(sent.status, 500);
    actAs(e);
    const list = await (await fetch(`${e.mail}/api/v1/search?query=${encodeURIComponent('to:' + email)}`)).json();
    assert.equal(list.messages?.length ?? 0, 0, 'a mail was sent');
    const users = await adminClient(e).auth.admin.listUsers({ perPage: 1000 });
    assert.ok(!users.data.users.some((u) => u.email === email), 'an Auth account was created');
  });
}

test('one address invited to both installations: each mail, link and role belongs to its own', async (t) => {
  const email = `both-${runId}@example.test`;
  const since = Date.now() - 1000;
  for (const [e, owner, role] of [[A, ownerA, 'editor'], [B, ownerB, 'viewer']] as const) {
    t.mock.restoreAll();
    asUser(t, e, owner.session);
    const sent = await invite(jsonRequest('/api/admin/users/invite', 'POST', { email, role_id: await roleId(owner.client, role) }));
    assert.equal(sent.status, 200);
  }
  const passwords: Record<string, string> = {};
  for (const e of [A, B]) {
    const link = linkIn(await mailTo(e, email, since));
    const jar = new Map<string, string>();
    assert.equal(location(await inBrowser(t, e, jar, () => callback(new NextRequest(link)))), '/reset-password');
    passwords[e.name] = randomBytes(18).toString('base64');
    const set = await inBrowser(t, e, jar, async () => (await createClient()).auth.updateUser({ password: passwords[e.name] }));
    assert.equal(set.error, null);
  }
  const roles: Record<string, unknown> = {};
  for (const e of [A, B]) {
    const session = (await signIn(e, email, passwords[e.name])).session;
    t.mock.restoreAll();
    asUser(t, e, session);
    roles[e.name] = (await (await me(jsonRequest('/api/me/permissions'))).json()).role?.name;
  }
  assert.deepEqual(roles, { a: 'editor', b: 'viewer' });
});

test('email change: both confirmation links land on this installation\'s callback', async (t) => {
  const account = await createAccount(A, 'change');
  const jar = new Map<string, string>();
  const signed = await inBrowser(t, A, jar, async () =>
    (await createClient()).auth.signInWithPassword({ email: account.email, password: account.password }));
  assert.equal(signed.error, null);
  const next = `changed-${runId}@example.test`;
  const since = Date.now() - 1000;
  const changed = await inBrowser(t, A, jar, async () =>
    (await createClient()).auth.updateUser({ email: next }, { emailRedirectTo: getInviteRedirectUrl() }));
  assert.equal(changed.error, null);
  // Secure email change: one link to the old address, one to the new, both
  // to this installation's callback.
  const links: URL[] = [];
  for (const to of [account.email, next]) {
    const link = linkIn(await mailTo(A, to, since));
    assert.equal(link.origin + link.pathname, 'http://localhost:3000/auth/callback');
    assert.equal(link.searchParams.get('type'), 'email_change');
    links.push(link);
  }
  // Following the first verifies it here and lands on the home page. The
  // local Auth (Supabase CLI 3.0.0) then completes the change, and the other
  // link is refused as used: either way it lands on a fixed login message.
  assert.equal(location(await inBrowser(t, A, jar, () => callback(new NextRequest(links[0])))), '/');
  const second = location(await inBrowser(t, A, jar, () => callback(new NextRequest(links[1]))));
  assert.ok(['/', '/login?error=link_invalid'].includes(second), second);
  const { data } = await adminClient(A).auth.admin.getUserById(account.id);
  assert.equal(data.user?.email, next);
});
