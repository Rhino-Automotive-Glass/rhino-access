// Owner checks of the local test entry point (scripts/test/target.mjs), with
// synthetic evidence: docker, the file system and Auth are stand-ins, so
// nothing here touches a real stack. Kept out of tests/*.test.ts because the
// Platform's application test copy holds only scripts/db.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  accessLocalTarget, authUrls, checkKeys, checkOrigins, loopbackOrigin, platformPortBase, platformTarget, TargetError,
} from '../../scripts/test/target.mjs';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

test('app origins are loopback only', () => {
  assert.equal(loopbackOrigin('http://localhost:3301', 'o'), 'http://localhost:3301');
  for (const bad of ['https://localhost:3301', 'http://127.0.0.1:3301', 'http://localhost', 'http://localhost:3301/',
    'http://access.example.com:3301', 'http://localhost:99999', 'http://user@localhost:3301']) {
    assert.throws(() => loopbackOrigin(bad, 'o'), TargetError, bad);
  }
});

const envOutput = (url: string, site = 'http://localhost:3301', stock?: string) => [
  'export NEXT_PUBLIC_CUSTOMER_ID=local-a', `export NEXT_PUBLIC_SITE_URL=${site}`, `export NEXT_PUBLIC_ACCESS_URL=${site}`,
  stock ? `export NEXT_PUBLIC_STOCK_URL=${stock}` : 'unset NEXT_PUBLIC_STOCK_URL',
  `export NEXT_PUBLIC_SUPABASE_URL=${url}`, 'export NEXT_PUBLIC_SUPABASE_ANON_KEY=anon.jwt.key',
  'export SUPABASE_SERVICE_ROLE_KEY=service.jwt.key', ''].join('\n');

test('access-local: only what access-db.sh vouched for, on the expected port', () => {
  const calls: string[][] = [];
  const target = accessLocalTarget('a', { run: (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    return envOutput('http://127.0.0.1:57321', 'http://localhost:3301', 'http://localhost:3201');
  } });
  assert.deepEqual(calls, [['bash', 'scripts/db/access-db.sh', 'env', '--env', 'a']]);
  assert.equal(target.url, 'http://127.0.0.1:57321');
  assert.equal(target.mail, 'http://127.0.0.1:57324');
  assert.deepEqual(target.redirects, ['http://localhost:3301/auth/callback', 'http://localhost:3201/auth/callback']);
  checkOrigins(target, { access: 'http://localhost:3301', stock: 'http://localhost:3201' });
  assert.throws(() => checkOrigins(target, { access: 'http://localhost:3302' }), /does not allow/);
  assert.throws(() => checkOrigins(target, { access: 'http://localhost:3301', stock: 'http://localhost:3202' }), /does not allow/);

  assert.throws(() => accessLocalTarget('c', { run: () => '' }), /a or b/);
  assert.throws(() => accessLocalTarget('a', { run: () => { throw new Error('refused'); } }), /refused environment a/);
  assert.throws(() => accessLocalTarget('a', { run: () => envOutput('http://127.0.0.1:57421') }), /not on/);
  assert.throws(() => accessLocalTarget('a', { run: () => envOutput('https://abcdefghijklmnopqrst.supabase.co') }), /not on/);
  assert.throws(() => accessLocalTarget('a', { run: () => envOutput('http://127.0.0.1:57321', 'https://access.example.com') }),
    /Site URL/);
  assert.throws(() => accessLocalTarget('a', { run: () => 'export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:57321\n' }),
    /did not report/);
});

// ── Platform evidence ─────────────────────────────────────────────────────

const customer = 'customer-a';
const work = `/synthetic/platform/.local/${customer}`;
const project = 'brilliant-1c-0123abcd-0123456789ab';
const token = 'a'.repeat(48);
const base = platformPortBase(customer);
const toml = `project_id = "${project}"\n[api]\nport = ${base + 1}\n[inbucket]\nenabled = true\nport = ${base + 4}\n`
  + `[auth]\nsite_url = "http://localhost:3301"\nadditional_redirect_urls = ["http://localhost:3301/auth/callback", "http://localhost:3201/auth/callback"]\n`;
const containerId = 'c'.repeat(64);

function evidence(changes: { owner?: Record<string, unknown>; toml?: string; inspect?: (name: string) => unknown; marker?: string;
  links?: boolean; keys?: { anon?: string; service?: string } } = {}) {
  const owner = { customer, work, base, project, token, config: sha(changes.toml ?? toml), signing: 'b'.repeat(64),
    container: containerId, ...changes.owner };
  const files: Record<string, string> = { [`${work}/owner.json`]: JSON.stringify(owner), [`${work}/supabase/config.toml`]: toml };
  if (changes.toml) files[`${work}/supabase/config.toml`] = changes.toml;
  const container = (name: string, port: string, internal: string, id = 'd'.repeat(64)) => ({
    Id: id, Name: '/' + name, State: { Running: true },
    Config: { Labels: { 'com.supabase.cli.project': project, 'com.supabase.cli.workdir': work } },
    HostConfig: { PortBindings: { [internal]: [{ HostPort: port }] } },
  });
  const inspect = changes.inspect ?? ((name: string) => name.startsWith('supabase_db_')
    ? container(name, String(base + 2), '5432/tcp', containerId) : container(name, String(base + 1), '8000/tcp'));
  return {
    run: (cmd: string, args: string[]) => {
      assert.equal(cmd, 'docker');
      if (args[0] === 'inspect') return JSON.stringify([inspect(args[1])]);
      if (args[0] === 'exec') return (changes.marker ?? `brilliant-platform-database disposable ${project} ${token}`) + '\n';
      throw new Error('unexpected docker ' + args.join(' '));
    },
    fs: {
      exists: (p: string) => p in files,
      realpath: (p: string) => (changes.links ? p + '.real' : p),
      read: (p: string) => files[p],
    },
    keys: { anon: 'anon', service: 'service', ...changes.keys },
  };
}

test('platform: complete, consistent evidence gives the customer\'s loopback API', () => {
  const target = platformTarget(`${work}/owner.json`, evidence());
  assert.equal(target.url, `http://127.0.0.1:${base + 1}`);
  assert.equal(target.mail, `http://127.0.0.1:${base + 4}`);
  assert.deepEqual(authUrls(toml), { site: 'http://localhost:3301',
    redirects: ['http://localhost:3301/auth/callback', 'http://localhost:3201/auth/callback'] });
  checkOrigins(target, { access: 'http://localhost:3301', stock: 'http://localhost:3201' });
});

test('platform: incomplete, foreign or inconsistent evidence is refused before any write', () => {
  const file = `${work}/owner.json`;
  const cases: [string, Parameters<typeof evidence>[0], RegExp, string?][] = [
    ['relative path', {}, /absolute path/, 'owner.json'],
    ['other file', {}, /absolute path/, `${work}/config.json`],
    ['outside .local', {}, /must be in/, `/synthetic/platform/${customer}/owner.json`],
    ['missing file', {}, /missing/, `${work}x/owner.json`],
    ['symlink', { links: true }, /link/],
    ['wrong customer', { owner: { customer: 'customer-b' } }, /incomplete/],
    ['other project name', { owner: { project: 'rhino-access-local-a' } }, /incomplete/],
    ['short token', { owner: { token: 'abc' } }, /incomplete/],
    ['wrong port base', { owner: { base: base + 10 } }, /incomplete/],
    ['edited config', { toml: toml + '# changed\n', owner: { config: sha(toml) } }, /does not match/],
    ['not running', { inspect: () => ({ State: { Running: false } }) }, /does not belong/],
    ['foreign labels', { inspect: (n: string) => ({ Name: '/' + n, State: { Running: true }, Config: { Labels: {
      'com.supabase.cli.project': 'other', 'com.supabase.cli.workdir': work } } }) }, /does not belong/],
    ['other container', { owner: { container: 'e'.repeat(64) } }, /not the recorded one/],
    ['wrong marker', { marker: 'rhino-access disposable local environment rhino-access-local-a' }, /marker/],
    ['no keys', { keys: { anon: '', service: '' } }, /ACCESS_TEST_ANON_KEY/],
  ];
  for (const [label, changes, message, path] of cases) {
    assert.throws(() => platformTarget(path ?? file, evidence(changes)), (e: Error) => e instanceof TargetError && message.test(e.message),
      label);
  }
});

test('keys must belong to the target\'s Auth, with the anon key unprivileged', async () => {
  const target = { url: 'http://127.0.0.1:57321', anonKey: 'anon', serviceKey: 'service' };
  const auth = (rules: Record<string, number>) => (async (url: string, init: { headers: Record<string, string> }) =>
    new Response(null, { status: rules[`${new URL(url).pathname}|${init.headers.apikey}`] ?? 401 })) as unknown as typeof fetch;
  const good = { '/auth/v1/settings|anon': 200, '/auth/v1/admin/users|service': 200 };
  await checkKeys(target, auth(good));
  await assert.rejects(checkKeys(target, auth({ ...good, '/auth/v1/settings|anon': 401 })), /anon key is not/);
  await assert.rejects(checkKeys(target, auth({ ...good, '/auth/v1/admin/users|service': 401 })), /service key is not/);
  await assert.rejects(checkKeys(target, auth({ ...good, '/auth/v1/admin/users|anon': 200 })), /admin rights/);
});
