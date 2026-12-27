// scripts/db/access-hosted.sh and scripts/db/auth-config.mjs without any
// network: every refusal below happens before a connection is attempted, and
// the Auth commands talk to a loopback stand-in for the Management API.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ref = 'abcdefghijklmnopqrst';
const other = 'zyxwvutsrqponmlkjihg';
const dir = mkdtempSync(join(tmpdir(), 'access-hosted-test-'));
const base = JSON.parse(readFileSync('tests/fixtures/installations/example.json', 'utf8'));

function installation(name: string, changes: Record<string, unknown> = {}) {
  const path = join(dir, name + '.json');
  writeFileSync(path, JSON.stringify({ ...base, ...changes }));
  return path;
}

interface Result { code: number; stdout: string; stderr: string }
function hosted(args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    execFile('bash', ['scripts/db/access-hosted.sh', ...args], {
      env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...env } as unknown as NodeJS.ProcessEnv, timeout: 20000,
    }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }));
  });
}
function authConfig(args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    execFile('node', ['scripts/db/auth-config.mjs', ...args], (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }));
  });
}

const directUrl = (project: string, port = 5432) => `postgresql://postgres:not-a-real-password@db.${project}.supabase.co:${port}/postgres`;

test('the shared Rhino project is refused for every command, read-only ones too', async () => {
  const rhino = installation('rhino', { project_ref: 'uzgomevojvzdzfunjhdr' });
  for (const args of [['plan'], ['status'], ['verify'], ['auth-check'], ['provision', '--confirm', 'uzgomevojvzdzfunjhdr'],
    ['auth-apply', '--confirm', 'uzgomevojvzdzfunjhdr']]) {
    const r = await hosted([...args, '--config', rhino], { ACCESS_DB_URL: directUrl('uzgomevojvzdzfunjhdr') });
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, /is protected/);
  }
});

test('writes need the project ref repeated', async () => {
  const file = installation('ok');
  for (const confirm of [[], ['--confirm', other]]) {
    for (const command of [['provision'], ['register', 'tests/fixtures/modules/stock.sql'], ['activate', 'stock'],
      ['deactivate', 'stock'], ['first-admin', '--email', 'a@example.test', '--user-id', '00000000-0000-4000-8000-000000000001'],
      ['auth-apply']]) {
      const r = await hosted([...command, '--config', file, ...confirm], { ACCESS_DB_URL: directUrl(ref) });
      assert.equal(r.code, 1);
      assert.match(r.stderr, new RegExp(`--confirm ${ref}`));
    }
  }
});

test('the database URL must belong to the installation project', async () => {
  const file = installation('ok');
  for (const [url, message] of [
    [directUrl(other), /is not project/],
    [directUrl(ref, 6543), /transaction pooler/],
    [`postgresql://postgres.${other}:x@aws-0-us-east-1.pooler.supabase.com:5432/postgres`, /does not belong/],
    [`postgresql://postgres:x@db.${ref}.supabase.co:5432/other`, /Expected database postgres/],
    [`postgresql://postgres:x@127.0.0.1:57322/postgres`, /is not project/],
    ['https://example.com', /not a postgresql/],
  ] as const) {
    const r = await hosted(['provision', '--config', file, '--confirm', ref], { ACCESS_DB_URL: url });
    assert.equal(r.code, 1, url);
    assert.match(r.stderr, message);
  }
  const local = installation('local', { project_ref: 'local-a', access_url: 'http://localhost:3000',
    redirect_urls: ['http://localhost:3000/auth/callback'], smtp: undefined });
  const r = await hosted(['provision', '--config', local, '--confirm', 'local-a'],
    { ACCESS_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:57422/postgres' });
  assert.match(r.stderr, /expected postgres@127\.0\.0\.1:57322/);
});

test('the Rhino profile is never registered in a customer project', async () => {
  const r = await hosted(['register', 'rhino', '--config', installation('ok'), '--confirm', ref], { ACCESS_DB_URL: directUrl(ref) });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /rhino profile is for Rhino only/);
});

test('installation files carry no Rhino address, secret or wildcard, and always SMTP', async () => {
  for (const [changes, message] of [
    [{ access_url: 'https://app.rhinoautoglass.mx', redirect_urls: ['https://app.rhinoautoglass.mx/auth/callback'] }, /Rhino address/],
    [{ redirect_urls: [...base.redirect_urls, 'https://code.app.rhinoautoglass.mx/auth/callback'] }, /Rhino address/],
    [{ redirect_urls: [...base.redirect_urls, 'https://rhino-access.vercel.app/auth/callback'] }, /Rhino address/],
    [{ redirect_urls: ['https://stock.example.com/auth/callback'] }, /must include https:\/\/access\.example\.com\/auth\/callback/],
    [{ redirect_urls: [...base.redirect_urls, 'https://*.example.com/**'] }, /wildcard/],
    [{ access_url: 'http://access.example.com' }, /https/],
    [{ access_url: 'https://access.example.com/admin' }, /origin/],
    [{ smtp: undefined }, /smtp is required/],
    [{ smtp: { ...base.smtp, pass: 'x' } }, /never goes in the file/],
    [{ project_ref: 'Not-A-Ref' }, /project_ref/],
    [{ extra: true }, /unknown key/],
  ] as const) {
    const r = await authConfig(['validate', installation('bad', changes as Record<string, unknown>)]);
    assert.equal(r.code, 2, JSON.stringify(changes));
    assert.match(r.stderr, message);
  }
});

test('the Management API address cannot be redirected elsewhere', async () => {
  const r = await hosted(['auth-check', '--config', installation('ok')],
    { SUPABASE_ACCESS_TOKEN: 't', SUPABASE_MANAGEMENT_API: 'https://attacker.example' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /must be https:\/\/api\.supabase\.com/);
});

test('auth-apply sets exactly the managed Auth settings, then auth-check passes', async (t) => {
  const token = 'sbp_test_' + 'x'.repeat(20);
  const smtpPassword = 'smtp-test-secret';
  const state: Record<string, unknown> = { site_url: 'http://localhost:3000', disable_signup: false, uri_allow_list: '' };
  const requests: { method: string; auth: string | undefined; body: Record<string, unknown> | null }[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method!, auth: req.headers.authorization, body });
    if (req.url !== `/v1/projects/${ref}/config/auth`) { res.writeHead(404).end(); return; }
    if (req.method === 'PATCH') Object.assign(state, body);
    const visible = { ...state };
    delete visible.smtp_pass; // the API never returns the SMTP password
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(visible));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const file = installation('ok');
  const env = { SUPABASE_ACCESS_TOKEN: token, SUPABASE_MANAGEMENT_API: api };

  // Drift is reported by key, without values; nothing is changed.
  const before = await hosted(['auth-check', '--config', file], env);
  assert.equal(before.code, 1);
  assert.match(before.stdout, /differs: site_url/);
  assert.match(before.stdout, /differs: disable_signup/);
  assert.match(before.stdout, /differs: mailer_templates_invite_content/);
  assert.ok(requests.every((r) => r.method === 'GET'));

  // First SMTP setup needs the password.
  const noPassword = await hosted(['auth-apply', '--config', file, '--confirm', ref], env);
  assert.equal(noPassword.code, 1);
  assert.match(noPassword.stderr, /ACCESS_SMTP_PASSWORD/);
  assert.ok(requests.every((r) => r.method === 'GET'));

  const applied = await hosted(['auth-apply', '--config', file, '--confirm', ref], { ...env, ACCESS_SMTP_PASSWORD: smtpPassword });
  assert.equal(applied.code, 0, applied.stderr);
  const patch = requests.find((r) => r.method === 'PATCH')!;
  assert.equal(patch.auth, `Bearer ${token}`);
  assert.equal(patch.body!.site_url, 'https://access.example.com');
  assert.equal(patch.body!.uri_allow_list, 'https://access.example.com/auth/callback,https://stock.example.com/auth/callback');
  assert.equal(patch.body!.disable_signup, true);
  assert.equal(patch.body!.mailer_autoconfirm, false);
  assert.equal(patch.body!.password_min_length, 6);
  assert.equal(patch.body!.smtp_host, 'smtp.example.com');
  assert.equal(patch.body!.smtp_pass, smtpPassword);
  assert.equal(patch.body!.mailer_subjects_invite, 'Invitación a Example Access');
  assert.match(String(patch.body!.mailer_templates_invite_content),
    /href="\{\{ \.RedirectTo \}\}\?token_hash=\{\{ \.TokenHash \}\}&amp;type=invite"/);
  for (const out of [applied.stdout, applied.stderr, before.stdout, before.stderr]) {
    assert.ok(!out.includes(smtpPassword) && !out.includes(token), 'secrets never printed');
  }
  assert.match(applied.stderr, /match/);

  // A later apply without the password keeps the configured one.
  const again = await hosted(['auth-apply', '--config', file, '--confirm', ref], env);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(requests.filter((r) => r.method === 'PATCH').at(-1)!.body!.smtp_pass, undefined);
  assert.equal(state.smtp_pass, smtpPassword);
});

test('local stacks take their Auth settings from access-db.sh, not the Management API', async () => {
  const local = installation('local', { project_ref: 'local-b', access_url: 'http://localhost:3000',
    redirect_urls: ['http://localhost:3000/auth/callback'], smtp: undefined });
  const r = await hosted(['auth-check', '--config', local], { SUPABASE_ACCESS_TOKEN: 't' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Local stacks/);
});

// ── Phase 2 installation identity (customer_id, stock_url) ────────────────

const phase2 = JSON.parse(readFileSync('tests/fixtures/installations/customer-example.json', 'utf8'));
function phase2File(name: string, changes: Record<string, unknown> = {}) {
  const path = join(dir, name + '.json');
  writeFileSync(path, JSON.stringify({ ...phase2, ...changes }));
  return path;
}

test('app-env prints the build settings of each app of the installation, never a key', async () => {
  const access = await authConfig(['app-env', phase2File('p2')]);
  assert.equal(access.code, 0, access.stderr);
  assert.equal(access.stdout, [
    'NEXT_PUBLIC_CUSTOMER_ID=example', 'NEXT_PUBLIC_SITE_URL=https://access.example.com',
    'NEXT_PUBLIC_ACCESS_URL=https://access.example.com', 'NEXT_PUBLIC_STOCK_URL=https://stock.example.com',
    `NEXT_PUBLIC_SUPABASE_URL=https://${ref}.supabase.co`, ''].join('\n'));
  const stock = await authConfig(['app-env', phase2File('p2'), 'stock']);
  assert.match(stock.stdout, /^NEXT_PUBLIC_SITE_URL=https:\/\/stock\.example\.com$/m);
  assert.doesNotMatch(access.stdout + stock.stdout, /KEY|SECRET|smtp/i);

  const accessOnly = phase2File('p2-access-only', { stock_url: undefined, redirect_urls: ['https://access.example.com/auth/callback'] });
  const only = await authConfig(['app-env', accessOnly]);
  assert.equal(only.code, 0, only.stderr);
  assert.doesNotMatch(only.stdout, /STOCK/);
  assert.equal((await authConfig(['app-env', accessOnly, 'stock'])).code, 2);
  // Phase 1 files stay valid, but name no customer to build for.
  assert.equal((await authConfig(['validate', installation('phase1')])).code, 0);
  assert.match((await authConfig(['app-env', installation('phase1')])).stderr, /needs customer_id/);
});

test('Phase 2 files: the allowlist holds exactly the installation\'s callbacks', async () => {
  for (const [changes, message] of [
    [{ customer_id: 'Example' }, /customer_id must be/],
    [{ customer_id: 'ex' }, /customer_id must be/],
    [{ customer_id: 'rhino' }, /Rhino's own installation/],
    [{ stock_url: 'https://access.example.com' }, /must differ/],
    [{ stock_url: 'https://stock.example.com/app' }, /must be an origin/],
    [{ stock_url: 'https://stock.app.rhinoautoglass.mx' }, /Rhino address/],
    [{ redirect_urls: ['https://access.example.com/auth/callback'] }, /must include https:\/\/stock\.example\.com\/auth\/callback/],
    [{ redirect_urls: [...phase2.redirect_urls, 'https://other.example.com/auth/callback'] }, /only list this installation's callbacks/],
    [{ redirect_urls: [...phase2.redirect_urls, 'https://access.example.com/other'] }, /only list this installation's callbacks/],
  ] as const) {
    const r = await authConfig(['validate', phase2File('bad', changes)]);
    assert.equal(r.code, 2, JSON.stringify(changes));
    assert.match(r.stderr, message);
  }
  const ok = JSON.parse((await authConfig(['validate', phase2File('p2')])).stdout);
  assert.deepEqual([ok.customer_id, ok.stock_url], ['example', 'https://stock.example.com']);
  const body = JSON.parse((await authConfig(['desired', phase2File('p2')])).stdout);
  assert.equal(body.site_url, 'https://access.example.com');
  assert.equal(body.uri_allow_list, 'https://access.example.com/auth/callback,https://stock.example.com/auth/callback');
});
