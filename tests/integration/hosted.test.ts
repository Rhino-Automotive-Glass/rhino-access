// Real integration: scripts/db/access-hosted.sh against environment b, which
// the integration run installed through it, the way a hosted customer
// project is installed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { adminClient, createAccount, env, ownerSql, runId } from './helpers';

const B = env('b');
const config = 'tests/fixtures/installations/local-b.json';

function hosted(...args: string[]) {
  const r = spawnSync('bash', ['scripts/db/access-hosted.sh', ...args], {
    encoding: 'utf8',
    env: { ...process.env, ACCESS_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:57422/postgres' },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('hosted: a provisioned project is up to date, verified, and re-provisioning changes nothing', () => {
  const plan = hosted('plan', '--config', config);
  assert.equal(plan.code, 0, plan.out);
  assert.match(plan.out, /access 20261221000000 /);
  assert.match(plan.out, /Access is up to date/);

  const verify = hosted('verify', '--config', config);
  assert.equal(verify.code, 0, verify.out);
  assert.match(verify.out, /Security invariants: .* passed/);

  const snapshot = () => ownerSql(B, 'SELECT count(*) FROM private.platform_migrations') + '|'
    + ownerSql(B, "SELECT md5(string_agg(name || hierarchy_level, ',' ORDER BY name)) FROM public.roles");
  const before = snapshot();
  const again = hosted('provision', '--config', config, '--confirm', 'local-b');
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /up to date/);
  assert.equal(snapshot(), before);
});

test('hosted: the first administrator exists once; writes need the ref; the wrong file is refused', async () => {
  const firstAdmin = (email: string, id: string) =>
    hosted('first-admin', '--config', config, '--confirm', 'local-b', '--email', email, '--user-id', id);
  const state = () => ownerSql(B, `SELECT (SELECT count(*) FROM public.user_roles) || '|' || (SELECT count(*) FROM public.audit_logs)`);
  const before = state();
  // The same person again: nothing to do, and nothing done.
  const again = firstAdmin(B.ownerEmail, B.ownerId);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /"status": "unchanged"/);
  // Anybody else: refused, whichever half of the identity is right.
  const other = await createAccount(B, 'second-admin');
  for (const [email, id] of [[other.email, other.id], [B.ownerEmail, other.id], [other.email, B.ownerId]]) {
    const refused = firstAdmin(email, id);
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /administrator already exists/);
  }
  // An invited or self-registered person who never opened the link.
  const { data } = await adminClient(B).auth.admin.createUser({ email: `unconfirmed-${runId}@example.test`, email_confirm: false });
  assert.match(firstAdmin(data.user!.email!, data.user!.id).out, /has not confirmed/);
  assert.equal(state(), before);

  const unconfirmed = hosted('provision', '--config', config);
  assert.equal(unconfirmed.code, 1);
  assert.match(unconfirmed.out, /--confirm local-b/);

  // Environment a's installation file against environment b's database.
  const wrong = hosted('plan', '--config', 'tests/fixtures/installations/local-a.json');
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /expected postgres@127\.0\.0\.1:57322/);
});

test('hosted: a file for another address of the same project writes nothing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'access-hosted-it-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const moved = join(dir, 'moved.json');
  writeFileSync(moved, JSON.stringify({ project_ref: 'local-b', product_name: 'Access', access_url: 'http://localhost:3100',
    redirect_urls: ['http://localhost:3100/auth/callback'] }));
  const access = () => ownerSql(B, "SELECT is_active || ' ' || url FROM public.connected_apps WHERE key = 'access'");
  const before = access();
  for (const args of [['provision'], ['register', 'tests/fixtures/modules/stock.sql'], ['activate', 'access'],
    ['first-admin', '--email', B.ownerEmail, '--user-id', B.ownerId]]) {
    const r = hosted(...args, '--config', moved, '--confirm', 'local-b');
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.out, /local-b is set up for http:\/\/localhost:3000, not http:\/\/localhost:3100/);
  }
  assert.equal(access(), before);
  assert.equal(JSON.parse(hosted('readiness', '--config', moved).out).waiting[0], 'access-url');
  // A deliberate move, and back.
  for (const [file, from, to] of [[moved, 'http://localhost:3000', 'http://localhost:3100'], [config, 'http://localhost:3100', 'http://localhost:3000']]) {
    const r = hosted('activate', 'access', '--replace-site-url', from, '--config', file, '--confirm', 'local-b');
    assert.equal(r.code, 0, r.out);
    assert.equal(access(), `true ${to}`);
  }
});

test('hosted: with another module installed, verify says what it did not check', (t) => {
  t.after(() => ownerSql(B, "DELETE FROM private.platform_migrations WHERE module = 'other_module'"));
  ownerSql(B, `INSERT INTO private.platform_migrations (module, version, name, checksum)
    VALUES ('other_module', '1', 'other.sql', repeat('a', 64))`);
  const verify = hosted('verify', '--config', config);
  assert.equal(verify.code, 3, verify.out);
  assert.match(verify.out, /Security invariants NOT checked.*other_module/);
});
