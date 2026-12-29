// scripts/db/onboarding.mjs: a Platform deployment v1 file, plus the operator
// inputs it lacks, checked and converted into Access's installation file.
// Offline: nothing here connects anywhere. Fixtures: tests/fixtures/onboarding.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { resolveInviteTarget } from '../app/lib/auth/inviteTarget';
import { resolveInstallation, type InstallationEnv } from '../app/lib/installation';

const FIXTURES = 'tests/fixtures/onboarding';
const HOSTED = ['access-only', 'standalone-stock', 'shared-cookies', 'add-stock'] as const;
const dir = mkdtempSync(join(tmpdir(), 'access-onboarding-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
type Json = Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));

let files = 0;
function temporary(value: unknown) {
  const path = join(dir, `${++files}.json`);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

/** JSON merge patch (RFC 7396): null removes a field. */
function patched(target: unknown, change: unknown): unknown {
  if (!change || typeof change !== 'object' || Array.isArray(change)) return change;
  const out: Json = { ...(target && typeof target === 'object' ? target as Json : {}) };
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete out[key]; else out[key] = patched(out[key], value);
  }
  return out;
}

// No environment but PATH: the check reads files, never a variable.
function onboarding(args: string[], cwd = '.', script = 'scripts/db/onboarding.mjs') {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd, env: { PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const inputs = (name: string) => ['--deployment', join(FIXTURES, `${name}.deployment.json`), '--operator', join(FIXTURES, `${name}.operator.json`)];
function report(args: string[]) {
  const r = onboarding(['check', ...args]);
  return { code: r.code, stderr: r.stderr, body: JSON.parse(r.stdout) };
}

for (const name of HOSTED) {
  test(`${name}: converts to exactly the expected installation file, which the hosted runner accepts`, () => {
    const converted = onboarding(['convert', ...inputs(name)]);
    assert.equal(converted.code, 0, converted.stderr);
    assert.deepEqual(JSON.parse(converted.stdout), fixture(`${name}.installation.json`));
    const accepted = spawnSync(process.execPath, ['scripts/db/auth-config.mjs', 'validate', temporary(JSON.parse(converted.stdout))], { encoding: 'utf8' });
    assert.equal(accepted.status, 0, accepted.stderr);
  });

  test(`${name}: the check is ready, and its app settings pass the app's own build validation`, () => {
    const { code, body } = report(inputs(name));
    assert.equal(code, 0);
    assert.deepEqual([body.contract, body.contractVersion, body.status], ['access-onboarding', 1, 'ready']);
    assert.deepEqual([body.problems, body.missing], [[], []]);
    const env = body.apps.access.env as InstallationEnv & { INVITE_APP_URL?: string };
    // The validators next.config.ts runs, auth-ui's deployment rules included.
    const installation = resolveInstallation(env);
    const deployment = fixture(`${name}.deployment.json`);
    assert.equal(installation.customerId, deployment.installation.id);
    assert.equal(installation.accessOrigin, deployment.apps.access.origin);
    assert.equal(installation.apps.stock, deployment.apps.stock.enabled ? deployment.apps.stock.origin : undefined);
    assert.equal(installation.deployment!.cookieMode, deployment.auth.cookieMode);
    assert.equal(installation.deployment!.cookieDomain, deployment.auth.cookieDomain);
    assert.equal(installation.branding.name, deployment.apps.access.branding?.name ?? null);
    const target = resolveInviteTarget(installation, env.INVITE_APP_URL) ?? installation.accessOrigin;
    assert.equal(body.invitations.redirectTo, `${target}/auth/callback`);
    assert.ok(body.auth.redirectUrls.includes(body.invitations.redirectTo));
    assert.deepEqual(body.auth.redirectUrls, Object.values(installation.apps).map((origin) => `${origin}/auth/callback`));
  });
}

test('the check describes the complete Auth setup, and says what it could not check', () => {
  const { body } = report(inputs('standalone-stock'));
  assert.equal(body.auth.siteUrl, 'https://access.customer-b.example');
  assert.equal(body.auth.signup, 'closed');
  assert.deepEqual(Object.keys(body.auth.templates).sort(), ['confirmation', 'email_change', 'invite', 'magic_link', 'recovery']);
  assert.equal(body.auth.templates.invite.subject, 'Invitación a Bravo');
  assert.match(body.auth.templates.invite.sha256, /^[0-9a-f]{64}$/);
  assert.equal(body.auth.smtp.adminEmail, 'no-reply@customer-b.example');
  assert.ok(body.notVerified.some((x: string) => /delivery/i.test(x)));
  assert.equal(body.invitations.app, 'stock');
});

test('secrets appear only as references, each with its one consumer', () => {
  const { body } = report(inputs('standalone-stock'));
  const byName = Object.fromEntries(body.secrets.map((s: { name: string }) => [s.name, s]));
  assert.equal(byName.ACCESS_SMTP_PASSWORD.reference, 'secret://vault/customer-b/production/smtp');
  assert.equal(byName.SUPABASE_SERVICE_ROLE_KEY.usedBy, 'the Access server only');
  // Deployment v1 has no reference for these: the operator supplies them.
  assert.equal(byName.ACCESS_DB_URL.reference, null);
  assert.equal(byName.SUPABASE_ACCESS_TOKEN.reference, null);
  assert.equal('SUPABASE_SERVICE_ROLE_KEY' in body.apps.access.env, false);
  assert.doesNotMatch(JSON.stringify(body.installationFile), /secret:|service|anon/i);
});

test('without operator inputs the check is incomplete and names every absent input', () => {
  const { code, body } = report(['--deployment', join(FIXTURES, 'standalone-stock.deployment.json')]);
  assert.equal(code, 3);
  assert.equal(body.status, 'incomplete');
  assert.deepEqual(body.missing.map((m: { input: string }) => m.input),
    ['smtp.host', 'smtp.port', 'smtp.user', 'smtp.adminEmail', 'smtp.senderName']);
  assert.equal(body.installationFile, null);
  const converted = onboarding(['convert', '--deployment', join(FIXTURES, 'standalone-stock.deployment.json')]);
  assert.equal(converted.code, 3);
  assert.equal(converted.stdout, '');
  assert.match(converted.stderr, /smtp\.host/);
});

for (const example of fixture('rejected.json').cases as { name: string; base: string; previous?: string; deployment?: Json; operator?: Json; code: string; field: string }[]) {
  test(`refused: ${example.name}`, () => {
    const deployment = temporary(patched(fixture(`${example.base}.deployment.json`), example.deployment ?? {}));
    const operator = fixture(`${example.base}.operator.json`);
    // An update of another environment comes with that environment's own inputs.
    const environment = (example.deployment?.environment as { name?: string })?.name;
    if (environment) operator.deployment = operator.deployment.replace(/@.*/, `@${environment}`);
    const args = ['--deployment', deployment, '--operator', temporary(patched(operator, example.operator ?? {})),
      ...(example.previous ? ['--previous', join(FIXTURES, `${example.previous}.deployment.json`)] : [])];
    const { code, body, stderr } = report(args);
    assert.equal(code, 2, stderr);
    assert.equal(body.status, 'refused');
    assert.ok(body.problems.some((p: Json) => p.code === example.code && p.field === example.field), JSON.stringify(body.problems));
    assert.equal(body.installationFile, null);
    assert.deepEqual(body.steps, []);
    // Never repeats a value that may be a secret.
    assert.doesNotMatch(JSON.stringify(body), /sb_secret_synthetic|"synthetic"/);
    const converted = onboarding(['convert', ...args]);
    assert.equal(converted.code, 2);
    assert.equal(converted.stdout, '');
  });
}

test('a deployment that states its mail account needs no operator inputs', () => {
  const file = join(FIXTURES, 'mail-in-deployment.deployment.json');
  const { code, body } = report(['--deployment', file]);
  assert.equal(code, 0, JSON.stringify(body.problems));
  assert.deepEqual(body.missing, []);
  // The same installation as with the account in the operator inputs.
  assert.deepEqual(body.installationFile, fixture('standalone-stock.installation.json'));
  assert.deepEqual(JSON.parse(onboarding(['convert', '--deployment', file]).stdout), fixture('standalone-stock.installation.json'));
  // Only the rate limit may still come from the operator.
  const operator = temporary({ operatorInputsVersion: 1, deployment: 'customer-b@production', emailRateLimitPerHour: 60 });
  const limited = report(['--deployment', file, '--operator', operator]);
  assert.equal(limited.code, 0);
  assert.equal(limited.body.installationFile.email_rate_limit_per_hour, 60);
  // Changing the account later is an Auth change, not a new installation.
  const renamed = temporary(patched(fixture('mail-in-deployment.deployment.json'), { mail: { senderName: 'Beta Vidrios' } }));
  const later = report(['--deployment', renamed, '--previous', file]);
  assert.deepEqual([later.body.change.kind, later.body.change.settings, later.body.change.accessEnv], ['update', ['smtp'], []]);
  assert.deepEqual(later.body.steps.map((s: { id: string }) => s.id), ['auth-apply', 'readiness', 'security']);
  // Local mail is captured by the stack.
  const local = report(['--deployment', temporary(patched(fixture('local-stock.deployment.json'), { mail: fixture('mail-in-deployment.deployment.json').mail }))]);
  assert.equal(local.code, 2);
  assert.equal(local.body.problems[0].field, 'mail');
});

test('shared cookie domains: whatever auth-ui would refuse at build time is refused here first', async () => {
  const { validate } = await import('../scripts/db/auth-config.mjs');
  const base = fixture('shared-cookies.installation.json');
  const verdict = (check: () => unknown) => { try { check(); return 'accepted'; } catch { return 'refused'; } };
  const both = (cookieDomain: string, accessHost: string, stockHost: string) => {
    const [access, stock] = [`https://${accessHost}`, `https://${stockHost}`];
    return {
      here: verdict(() => validate({ ...base, access_url: access, stock_url: stock, cookie_domain: cookieDomain,
        redirect_urls: [`${access}/auth/callback`, `${stock}/auth/callback`] })),
      build: verdict(() => resolveInstallation({ NEXT_PUBLIC_CUSTOMER_ID: 'customer-a', NEXT_PUBLIC_SITE_URL: access,
        NEXT_PUBLIC_ACCESS_URL: access, NEXT_PUBLIC_STOCK_URL: stock, NEXT_PUBLIC_AUTH_COOKIE_MODE: 'shared',
        NEXT_PUBLIC_AUTH_COOKIE_DOMAIN: cookieDomain, NEXT_PUBLIC_SUPABASE_URL: `https://${base.project_ref}.supabase.co` } as InstallationEnv)),
    };
  };
  for (const zone of ['apps.customer-a.example', 'apps.customer-a.com.mx']) {
    assert.deepEqual(both(zone, `access.${zone}`, `stock.${zone}`), { here: 'accepted', build: 'accepted' }, zone);
  }
  let refusedByBuild = 0;
  for (const zone of ['vercel.app', 'customer-a.vercel.app', 'netlify.app', 'github.io', 'pages.dev', 'workers.dev', 'herokuapp.com',
    'supabase.co', 'ngrok.io', 'com', 'com.mx', 'example', 'customer-a.example', 'customer-a.com.mx', 'app.rhinoautoglass.mx', 'rhinoautoglass.mx',
    'localhost', '.apps.customer-a.example', 'APPS.customer-a.example', 'apps.customer-a.example.']) {
    const plain = zone.replace(/^\.|\.$/g, '').toLowerCase();
    const { here, build } = both(zone, `access.${plain}`, `stock.${plain}`);
    if (build === 'refused') { refusedByBuild++; assert.equal(here, 'refused', `auth-ui refuses ${zone}; the offline check does not`); }
  }
  assert.ok(refusedByBuild >= 10, `only ${refusedByBuild} refused by auth-ui: this list no longer tests its rules`);
  assert.deepEqual(both('apps.customer-a.example', 'access.apps.customer-a.example', 'stock.customer-a.example'), { here: 'refused', build: 'refused' });
});

test('adding Stock later changes only Stock\'s settings', () => {
  const { code, body } = report([...inputs('add-stock'), '--previous', join(FIXTURES, 'access-only.deployment.json')]);
  assert.equal(code, 0);
  assert.equal(body.change.kind, 'add-stock');
  assert.deepEqual(body.change.settings, ['redirect_urls', 'stock_url']);
  assert.deepEqual(body.change.accessEnv, ['NEXT_PUBLIC_STOCK_URL']);
  // Nobody is bootstrapped twice, and nothing is activated before Stock is ready.
  const ids = body.steps.map((s: { id: string }) => s.id);
  assert.ok(!ids.includes('first-admin') && !ids.includes('create-first-user'));
  assert.ok(ids.indexOf('stock-health') < ids.indexOf('activate-stock'));

  const same = report([...inputs('access-only'), '--previous', join(FIXTURES, 'access-only.deployment.json')]);
  assert.equal(same.body.change.kind, 'none');
});

test('every step has one owner, and exactly one step installs the database', () => {
  for (const [args, owner] of [[[], 'platform'], [['--installer', 'access'], 'access']] as const) {
    for (const name of ['access-only', 'standalone-stock']) {
      if (name === 'standalone-stock' && owner === 'access') continue;
      const { body } = report([...inputs(name), ...args]);
      const installs = body.steps.filter((s: { installsSchema?: boolean }) => s.installsSchema);
      assert.deepEqual(installs.map((s: { owner: string }) => s.owner), [owner]);
      assert.ok(body.steps.every((s: { owner: string }) => ['operator', 'platform', 'access'].includes(s.owner)));
      const ids = body.steps.map((s: { id: string }) => s.id);
      assert.equal(new Set(ids).size, ids.length);
      // Mail settings exist before the first account, the first administrator before activation.
      assert.ok(ids.indexOf('auth-apply') < ids.indexOf('create-first-user'));
      assert.ok(ids.indexOf('create-first-user') < ids.indexOf('first-admin'));
      if (name === 'standalone-stock') assert.ok(ids.indexOf('first-admin') < ids.indexOf('activate-stock'));
      else assert.ok(!ids.some((id: string) => id.includes('stock')));
    }
  }
  // Access's runner installs Access alone.
  const { code, body } = report([...inputs('standalone-stock'), '--installer', 'access']);
  assert.equal(code, 2);
  assert.equal(body.problems[0].code, 'installer');
});

test('a local Platform target: settings only, no hosted command and no SMTP', () => {
  const { code, body } = report(['--deployment', join(FIXTURES, 'local-stock.deployment.json')]);
  assert.equal(code, 0, JSON.stringify(body.problems));
  assert.deepEqual([body.target.kind, body.target.hostedRunner], ['local', false]);
  assert.equal(body.auth.smtp, null);
  assert.deepEqual(body.auth.redirectUrls, ['http://localhost:3302/auth/callback', 'http://localhost:3202/auth/callback']);
  assert.ok(!body.steps.some((s: { run?: string }) => s.run?.includes('access-hosted.sh')));
  // Its project address belongs to the stack the provisioner starts.
  assert.equal('NEXT_PUBLIC_SUPABASE_URL' in body.apps.access.env, false);
  assert.equal(onboarding(['convert', '--deployment', join(FIXTURES, 'local-stock.deployment.json')]).code, 2);
});

test('the check runs from a copy that holds only its listed files', () => {
  const copy = mkdtempSync(join(dir, 'copy-'));
  const listed = onboarding(['files']).stdout.trim().split('\n');
  for (const file of listed) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(file, join(copy, file));
  }
  const args = ['check', ...inputs('standalone-stock').map((a) => (a.startsWith('--') ? a : resolve(a)))];
  const there = onboarding(args, copy);
  assert.equal(there.code, 0, there.stderr);
  assert.equal(there.stdout, onboarding(args).stdout);
  // The protected list is one of them: without it the check refuses to answer.
  assert.ok(listed.includes('scripts/db/protected-projects'));
});

test('unreadable input and bad usage are refused with a report', () => {
  const broken = join(dir, 'broken.json');
  writeFileSync(broken, '{ "serviceRoleKey": "sb_secret_synthetic');
  const { code, body } = report(['--deployment', broken]);
  assert.equal(code, 2);
  assert.equal(body.problems[0].code, 'unreadable');
  assert.doesNotMatch(JSON.stringify(body), /sb_secret_synthetic/);
  assert.equal(onboarding(['check']).code, 2);
  assert.equal(onboarding(['apply']).code, 2);
});
