// scripts/db/access-hosted.sh and scripts/db/auth-config.mjs without any
// network: every refusal below happens before a connection is attempted, and
// the Auth commands talk to a loopback stand-in for the Management API.
import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ref = 'abcdefghijklmnopqrst';
const other = 'zyxwvutsrqponmlkjihg';
const dir = mkdtempSync(join(tmpdir(), 'access-hosted-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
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

// ── Phase 4B: complete setup checks before any write ──────────────────────

test('SMTP sender settings are checked before anything uses them', async () => {
  for (const [smtp, message] of [
    [{ host: 'smtp://smtp.example.com' }, /smtp\.host/],
    [{ host: 'localhost' }, /smtp\.host/],
    [{ host: '10.0.0.5' }, /smtp\.host/],
    [{ host: 587 }, /smtp\.host/],
    [{ user: 'api key' }, /smtp\.user/],
    [{ user: 'apikey\nX' }, /smtp\.user/],
    [{ admin_email: 'Example <no-reply@example.com>' }, /smtp\.admin_email/],
    [{ admin_email: 'a@example.com,b@example.com' }, /smtp\.admin_email/],
    [{ admin_email: 'no-reply@app.rhinoautoglass.mx' }, /Rhino address/],
    [{ sender_name: 'Example\r\nBcc: x@evil.test' }, /smtp\.sender_name/],
    [{ sender_name: 'Example <x@evil.test>' }, /smtp\.sender_name/],
    [{ sender_name: 'Rhino Access' }, /Rhino/],
  ] as const) {
    const r = await authConfig(['validate', installation('smtp', { smtp: { ...base.smtp, ...smtp } })]);
    assert.equal(r.code, 2, JSON.stringify(smtp));
    assert.match(r.stderr, message);
  }
});

const phase4 = JSON.parse(readFileSync('tests/fixtures/onboarding/shared-cookies.installation.json', 'utf8'));
const phase4Ref: string = phase4.project_ref;
function phase4File(name: string, changes: Record<string, unknown> = {}) {
  const path = join(dir, name + '.json');
  writeFileSync(path, JSON.stringify({ ...phase4, ...changes }));
  return path;
}

test('installation files may state cookies, invitations, brand and first administrator; app-env prints them', async () => {
  const access = await authConfig(['app-env', phase4File('p4')]);
  assert.equal(access.code, 0, access.stderr);
  assert.equal(access.stdout, [
    'NEXT_PUBLIC_CUSTOMER_ID=customer-a', 'NEXT_PUBLIC_SITE_URL=https://access.apps.customer-a.example',
    'NEXT_PUBLIC_ACCESS_URL=https://access.apps.customer-a.example', 'NEXT_PUBLIC_STOCK_URL=https://stock.apps.customer-a.example',
    `NEXT_PUBLIC_SUPABASE_URL=https://${phase4Ref}.supabase.co`,
    'NEXT_PUBLIC_AUTH_COOKIE_MODE=shared', 'NEXT_PUBLIC_AUTH_COOKIE_DOMAIN=apps.customer-a.example',
    'NEXT_PUBLIC_BRAND_NAME=Alfa', 'NEXT_PUBLIC_BRAND_ORGANIZATION=Alfa Vidrios Demo',
    'NEXT_PUBLIC_BRAND_LOGO=https://assets.customer-a.example/brand/logo.png', ''].join('\n'));
  const toStock = await authConfig(['app-env', phase4File('p4-stock', { invite_app: 'stock' })]);
  assert.match(toStock.stdout, /^INVITE_APP_URL=https:\/\/stock\.apps\.customer-a\.example$/m);
  // Stock shares the cookie settings; its brand and invitations are its own.
  const stock = await authConfig(['app-env', phase4File('p4'), 'stock']);
  assert.match(stock.stdout, /^NEXT_PUBLIC_AUTH_COOKIE_DOMAIN=apps\.customer-a\.example$/m);
  assert.doesNotMatch(stock.stdout, /BRAND|INVITE/);
  const custom = await authConfig(['app-env', phase4File('p4-domain', { supabase_url: 'https://auth.customer-a.example' })]);
  assert.match(custom.stdout, /^NEXT_PUBLIC_SUPABASE_URL=https:\/\/auth\.customer-a\.example$/m);

  for (const [changes, message] of [
    [{ cookie_mode: 'rhino-legacy', cookie_domain: undefined }, /cookie_mode/],
    [{ cookie_mode: 'host-only' }, /cookie_domain/],
    [{ cookie_domain: undefined }, /cookie_domain/],
    [{ cookie_domain: 'customer-a.example' }, /cookie_domain/],
    [{ cookie_domain: 'apps.customer-b.example' }, /cookie_domain/],
    [{ invite_app: 'code' }, /invite_app/],
    [{ invite_app: 'stock', stock_url: undefined, redirect_urls: ['https://access.apps.customer-a.example/auth/callback'] }, /invite_app/],
    [{ first_admin_email: 'not an address' }, /first_admin_email/],
    [{ environment: 'Production!' }, /environment/],
    [{ supabase_url: 'https://zyxwvutsrqponmlkjihg.supabase.co' }, /supabase_url/],
    [{ branding: { name: 'Rhino' } }, /Rhino/],
    [{ branding: { colour: 'red' } }, /unknown branding key/],
    [{ access_url: 'https://127.0.0.1', redirect_urls: ['https://127.0.0.1/auth/callback'] }, /access_url/],
  ] as const) {
    const r = await authConfig(['validate', phase4File('p4-bad', changes as Record<string, unknown>)]);
    assert.equal(r.code, 2, JSON.stringify(changes));
    assert.match(r.stderr, message);
  }
});

test('activate opens only the installation\'s own address for that app, checked before any connection', async () => {
  const file = phase4File('p4');
  const activate = (args: string[], config = file, project = phase4Ref) =>
    hosted(['activate', ...args, '--config', config, '--confirm', project]);
  for (const [args, message] of [
    [['stock', '--url', 'https://stock.evil.test'], /not this installation's address for stock/],
    [['stock', '--url', 'https://stock.apps.customer-b.example'], /not this installation's address for stock/],
    [['stock', '--url', 'https://access.apps.customer-a.example'], /not this installation's address for stock/],
    [['stock', '--url', 'https://stock.apps.customer-a.example/app'], /not this installation's address for stock/],
    [['stock', '--url', 'http://stock.apps.customer-a.example'], /not this installation's address for stock/],
    [['code', '--url', 'https://code.app.rhinoautoglass.mx'], /not an app of this installation/],
    [['code'], /not an app of this installation/],
  ] as const) {
    const r = await activate([...args]);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, message);
    assert.doesNotMatch(r.stderr, /ACCESS_DB_URL/, 'refused before connecting');
  }
  // Its own address, given or not, goes on to the database.
  for (const args of [['stock'], ['stock', '--url', 'https://stock.apps.customer-a.example'], ['stock', '--url', 'https://stock.apps.customer-a.example/']]) {
    assert.match((await activate(args)).stderr, /Set ACCESS_DB_URL/);
  }
  const accessOnly = join('tests/fixtures/onboarding', 'access-only.installation.json');
  assert.match((await activate(['stock'], accessOnly, 'cccccccccccccccccccc')).stderr, /not an app of this installation/);
  // Phase 1 files name no Stock: an address must be one of their callbacks' origins.
  assert.match((await activate(['stock', '--url', 'https://stock.evil.test'], installation('ok'), ref)).stderr, /not this installation's address/);
  assert.match((await activate(['stock', '--url', 'https://stock.example.com'], installation('ok'), ref)).stderr, /Set ACCESS_DB_URL/);
});

test('first-admin is limited to the identity the installation names', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const run = (args: string[], config = phase4File('p4')) => hosted(['first-admin', ...args, '--config', config, '--confirm', phase4Ref]);
  const other = await run(['--email', 'someone@customer-a.example', '--user-id', id]);
  assert.equal(other.code, 1);
  assert.match(other.stderr, /names another first administrator/);
  assert.doesNotMatch(other.stderr, /ACCESS_DB_URL/);
  assert.match((await run(['--user-id', id])).stderr, /Set ACCESS_DB_URL/, 'the file names the address');
  assert.match((await run(['--email', 'ADMIN@customer-a.example', '--user-id', id])).stderr, /Set ACCESS_DB_URL/);
  assert.match((await run([])).stderr, /--user-id/);
  assert.match((await run(['--user-id', 'not-a-uuid'])).stderr, /UUID/);
  const unnamed = phase4File('p4-unnamed', { first_admin_email: undefined });
  assert.match((await run(['--user-id', id], unnamed)).stderr, /--email/);
});

const token = 'sbp_test_' + 'y'.repeat(20);
const smtpPassword = 'smtp-synthetic-password';

/** A loopback stand-in for the Management API, holding one project's Auth settings. */
async function managementApi(t: TestContext, state: Record<string, unknown>,
  onPatch?: (res: ServerResponse, apply: () => void) => boolean | Promise<boolean>) {
  const requests: { method: string; body: Record<string, unknown> | null }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ method: req.method!, body });
    const apply = () => { Object.assign(state, body); };
    if (req.method === 'PATCH') {
      if (onPatch && await onPatch(res, apply)) return;
      if (!onPatch) apply();
    }
    const visible = { ...state };
    delete visible.smtp_pass;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(visible));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = { SUPABASE_ACCESS_TOKEN: token, SUPABASE_MANAGEMENT_API: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  return { env, requests, state, patches: () => requests.filter((r) => r.method === 'PATCH') };
}
const NEW_PROJECT = { site_url: 'http://localhost:3000', disable_signup: false, uri_allow_list: '' };
const noSecrets = (r: Result) => assert.ok(![r.stdout, r.stderr].some((out) => out.includes(token) || out.includes(smtpPassword)), 'secrets never printed');
const apply = (env: Record<string, string>, ...args: string[]) => hosted(['auth-apply', '--config', phase4File('p4'), '--confirm', phase4Ref, ...args], env);

test('auth-apply refuses a project already set up for another address, before any write', async (t) => {
  const api = await managementApi(t, { ...NEW_PROJECT, site_url: 'https://access-preview.customer-a.example' });
  const env = { ...api.env, ACCESS_SMTP_PASSWORD: smtpPassword };
  const refused = await apply(env);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /set up for https:\/\/access-preview\.customer-a\.example/);
  assert.equal((await apply(env, '--replace-site-url', 'https://access.other.example')).code, 1);
  assert.equal(api.patches().length, 0);
  // A deliberate move names the address it replaces.
  const moved = await apply(env, '--replace-site-url', 'https://access-preview.customer-a.example');
  assert.equal(moved.code, 0, moved.stderr);
  assert.equal(api.state.site_url, 'https://access.apps.customer-a.example');
  noSecrets(refused); noSecrets(moved);
});

test('auth-apply never touches a project that serves Rhino', async (t) => {
  for (const state of [{ site_url: 'https://app.rhinoautoglass.mx' },
    { uri_allow_list: 'http://localhost:3000/**,https://code.app.rhinoautoglass.mx/auth/callback' }]) {
    const api = await managementApi(t, { ...NEW_PROJECT, ...state });
    const r = await apply({ ...api.env, ACCESS_SMTP_PASSWORD: smtpPassword }, '--replace-site-url', 'https://app.rhinoautoglass.mx');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Rhino address/);
    assert.equal(api.patches().length, 0);
  }
});

test('a stored SMTP password is never kept for another mail account', async (t) => {
  const api = await managementApi(t, { ...NEW_PROJECT });
  assert.equal((await apply({ ...api.env, ACCESS_SMTP_PASSWORD: smtpPassword })).code, 0);
  const before = api.patches().length;
  for (const change of [{ host: 'smtp.other-provider.example' }, { user: 'another-account' }]) {
    const file = phase4File('p4-smtp', { smtp: { ...phase4.smtp, ...change } });
    const r = await hosted(['auth-apply', '--config', file, '--confirm', phase4Ref], api.env);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /ACCESS_SMTP_PASSWORD/);
    assert.equal(api.patches().length, before);
  }
  // The same account with another sender name keeps it.
  const renamed = phase4File('p4-smtp', { smtp: { ...phase4.smtp, sender_name: 'Alfa Vidrios' } });
  assert.equal((await hosted(['auth-apply', '--config', renamed, '--confirm', phase4Ref], api.env)).code, 0);
  assert.equal(api.state.smtp_pass, smtpPassword);
});

test('an interrupted auth-apply is visible to auth-check and finished by running it again', async (t) => {
  let mode: 'fail' | 'lose-answer' | 'ignore' | 'ok' = 'fail';
  const api = await managementApi(t, { ...NEW_PROJECT }, (res, applyChange) => {
    if (mode === 'fail') { res.writeHead(500).end('{"message":"synthetic"}'); return true; }
    if (mode === 'ignore') return false;
    applyChange();
    if (mode === 'lose-answer') { res.destroy(); return true; }
    return false;
  });
  const env = { ...api.env, ACCESS_SMTP_PASSWORD: smtpPassword };
  const check = () => hosted(['auth-check', '--config', phase4File('p4')], api.env);

  const failed = await apply(env);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /answered 500/);
  assert.equal(api.state.disable_signup, false);
  assert.equal((await check()).code, 1, 'nothing was applied, and the check says so');

  // Accepted but not applied: the read-back catches it.
  mode = 'ignore';
  const ignored = await apply(env);
  assert.equal(ignored.code, 1);
  assert.match(ignored.stdout, /differs: disable_signup/);

  // Applied, but the answer never arrived: the command fails, the check settles it.
  mode = 'lose-answer';
  const lost = await apply(env);
  assert.equal(lost.code, 1);
  assert.match(lost.stderr, /auth-check/);
  assert.equal((await check()).code, 0);
  mode = 'ok';
  assert.equal((await apply(env)).code, 0);
  for (const r of [failed, ignored, lost]) noSecrets(r);
});

test('stopping auth-apply halfway leaves no secret on disk', async (t) => {
  let reached: () => void;
  const patching = new Promise<void>((r) => { reached = r; });
  const api = await managementApi(t, { ...NEW_PROJECT }, () => { reached(); return true; }); // never answers
  const work = mkdtempSync(join(dir, 'stop-'));
  const child = spawn('bash', ['scripts/db/access-hosted.sh', 'auth-apply', '--config', phase4File('p4'), '--confirm', phase4Ref], {
    env: { PATH: process.env.PATH!, HOME: process.env.HOME!, TMPDIR: work, ...api.env, ACCESS_SMTP_PASSWORD: smtpPassword } as unknown as NodeJS.ProcessEnv,
    stdio: 'ignore', detached: true,
  });
  const exited = new Promise((r) => child.on('exit', (status, signal) => r(signal ?? status)));
  assert.equal(await Promise.race([patching.then(() => 'patching'), exited]), 'patching', 'the run ended before its write');
  assert.ok(readdirSync(work).length > 0, 'the run keeps its private files while it works');
  process.kill(-child.pid!, 'SIGTERM');
  assert.notEqual(await exited, 0);
  assert.deepEqual(readdirSync(work), []);
});

test('adding Stock later changes only the allowlist, and needs no new secret', async (t) => {
  const fixture = (name: string) => `tests/fixtures/onboarding/${name}.installation.json`;
  const project = 'cccccccccccccccccccc';
  const run = (command: string, file: string, env: Record<string, string>) =>
    hosted([command, '--config', file, ...(command === 'auth-apply' ? ['--confirm', project] : [])], env);
  const api = await managementApi(t, { ...NEW_PROJECT });
  const first = await run('auth-apply', fixture('access-only'), { ...api.env, ACCESS_SMTP_PASSWORD: smtpPassword });
  assert.equal(first.code, 0, first.stderr);
  const before = structuredClone(api.state);
  assert.equal(before.uri_allow_list, 'https://access.customer-c.example/auth/callback');
  const due = await run('auth-check', fixture('add-stock'), api.env);
  assert.equal(due.code, 1);
  assert.deepEqual(due.stdout.match(/differs: \w+/g), ['differs: uri_allow_list']);

  const second = await run('auth-apply', fixture('add-stock'), api.env);
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(api.state, { ...before,
    uri_allow_list: 'https://access.customer-c.example/auth/callback,https://stock.customer-c.example/auth/callback' });
});
