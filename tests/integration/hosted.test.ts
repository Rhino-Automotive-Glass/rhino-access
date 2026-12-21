// Real integration: scripts/db/access-hosted.sh against environment b, which
// the integration run installed through it, the way a hosted customer
// project is installed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { env, ownerSql } from './helpers';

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

test('hosted: the first administrator exists once; writes need the ref; the wrong file is refused', () => {
  const second = hosted('first-admin', '--config', config, '--confirm', 'local-b',
    '--email', B.ownerEmail, '--user-id', B.ownerId);
  assert.notEqual(second.code, 0);
  assert.match(second.out, /administrator already exists/);

  const unconfirmed = hosted('provision', '--config', config);
  assert.equal(unconfirmed.code, 1);
  assert.match(unconfirmed.out, /--confirm local-b/);

  // Environment a's installation file against environment b's database.
  const wrong = hosted('plan', '--config', 'tests/fixtures/installations/local-a.json');
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /expected postgres@127\.0\.0\.1:57322/);
});
