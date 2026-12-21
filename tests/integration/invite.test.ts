// Real integration: an admin invite on a standalone installation, from the
// email Auth delivers (Mailpit) through this app's /auth/callback to a
// chosen password. The stack loads supabase/auth-templates, the same
// templates access-hosted.sh applies to hosted projects.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import nextHeaders from 'next/headers';
import { NextRequest } from 'next/server';
import { POST as invite } from '@/app/api/admin/users/invite/route';
import { GET as callback } from '@/app/auth/callback/route';
import { GET as me } from '@/app/api/me/permissions/route';
import { createClient } from '@/app/lib/supabase/server';
import { asUser, env, jsonRequest, roleId, runId, signIn, type Env } from './helpers';
import { randomBytes } from 'node:crypto';

const A = env('a');

/** A browser's cookie jar for localhost:3000, shared by every handler call. */
function browser(t: TestContext, e: Env) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = e.url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = e.anon;
  process.env.SUPABASE_SERVICE_ROLE_KEY = e.service;
  const jar = new Map<string, string>();
  t.mock.method(nextHeaders, 'headers', async () => new Headers({ host: 'localhost:3000' }));
  t.mock.method(nextHeaders, 'cookies', async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (value === '' || options?.maxAge === 0) jar.delete(name); else jar.set(name, value);
    },
  }));
  return jar;
}

async function inviteEmail(e: Env, to: string) {
  for (let i = 0; i < 40; i++) {
    const list = await (await fetch(`${e.mail}/api/v1/search?query=${encodeURIComponent('to:' + to)}`)).json();
    const id = list.messages?.[0]?.ID;
    if (id) return (await fetch(`${e.mail}/api/v1/message/${id}`)).json();
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('No invitation email for ' + to);
}

test('invite: the link lands on this installation and the invitee chooses a password here', async (t) => {
  const owner = await signIn(A, A.ownerEmail, A.ownerPassword);
  const viewer = await roleId(owner.client, 'viewer');
  const email = `invitee-${runId}@example.test`;

  asUser(t, A, owner.session);
  const sent = await invite(jsonRequest('/api/admin/users/invite', 'POST', { email, role_id: viewer }));
  assert.equal(sent.status, 200, JSON.stringify(await sent.clone().json()));

  // The email: the repository's template, this installation's callback.
  const message = await inviteEmail(A, email);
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
  assert.ok([...jar.keys()].some((name) => name.startsWith('sb-127-auth-token')), 'session cookie set');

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
