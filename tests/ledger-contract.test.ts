// The provisioning ledger contract published by supabase/module.json, without
// a database: what the manifest and the SQL file say, what the checker
// refuses, that the provisioners check it before they connect, and that a
// clean distribution is complete. tests/provisioning-ledger.sh runs the
// installers against a real PostgreSQL.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LEDGER = 'provisioning/platform-migrations.sql';
const contract = { version: 1, file: LEDGER, table: 'private.platform_migrations' };
const ledgerSql = readFileSync(join('supabase', LEDGER), 'utf8');
const ref = 'abcdefghijklmnopqrst';

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'access-ledger-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A module directory holding only a manifest and, unless null, a ledger file. */
function moduleDir(t: TestContext, provisioningLedger: unknown, sql: string | null = ledgerSql) {
  const dir = temporary(t);
  mkdirSync(join(dir, 'provisioning'));
  writeFileSync(join(dir, 'module.json'), JSON.stringify({ module: 'access', provisioningLedger }));
  if (sql !== null) writeFileSync(join(dir, LEDGER), sql);
  return dir;
}

function run(command: string, args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
  const r = spawnSync(command, args, {
    cwd: options.cwd, encoding: 'utf8', timeout: 20000,
    env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...options.env } as unknown as NodeJS.ProcessEnv,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
const checker = (...args: string[]) => run('node', ['scripts/db/ledger-contract.mjs', ...args]);

function refused(dir: string, message: RegExp) {
  for (const command of ['check', 'sql']) {
    const r = checker(command, dir);
    assert.equal(r.code, 2, `${command}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, message);
    assert.equal(r.stdout, '', 'nothing that could be executed is printed');
  }
}

test('the manifest publishes exactly the version 1 contract, and nothing else about it changed', () => {
  const manifest = JSON.parse(readFileSync('supabase/module.json', 'utf8'));
  assert.deepEqual(manifest.provisioningLedger, contract);
  assert.equal(manifest.module, 'access');
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.baseline.file, 'baseline/access.sql');
  assert.equal(manifest.baseline.cutoff, '20261220002000');
  assert.equal(manifest.migrations.directory, 'migrations');
  assert.equal(manifest.registrationApiSince, '20261221000000');
});

test('the canonical SQL passes the check, which prints the same bytes and their sha256', () => {
  const sql = checker('sql');
  assert.equal(sql.code, 0, sql.stderr);
  assert.equal(sql.stdout, ledgerSql);
  const check = checker('check');
  assert.equal(check.code, 0, check.stderr);
  const sha256 = createHash('sha256').update(ledgerSql).digest('hex');
  assert.deepEqual(JSON.parse(check.stdout), { ...contract, sha256 });
  // A changed definition is a new contract version: consumers pin this value.
  assert.ok(readFileSync('docs/platform/phase-1c-handoff.md', 'utf8').includes(sha256),
    'docs/platform/phase-1c-handoff.md must name the current fingerprint');
});

test('the ledger is defined in one place only', () => {
  const found = execFileSync('grep', ['-rliE', 'create table[^;]*platform_migrations', 'scripts', 'supabase'],
    { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(found, ['supabase/' + LEDGER]);
});

test('a missing or empty ledger file is refused', (t) => {
  refused(moduleDir(t, contract, null), /missing ledger file provisioning\/platform-migrations\.sql/);
  for (const sql of ['', '\n \n', '-- only a comment\n/* and another */\n']) refused(moduleDir(t, contract, sql), /is empty/);
});

test('a missing contract, and any version but 1, is refused', (t) => {
  for (const absent of [undefined, null, 'provisioning/platform-migrations.sql']) {
    refused(moduleDir(t, absent), /has no provisioningLedger contract/);
  }
  for (const version of [2, 0, '1', 1.5, null, undefined, [1]]) {
    refused(moduleDir(t, { ...contract, version }), /unsupported provisioningLedger version/);
  }
});

test('another table is refused, in the manifest and in the SQL', (t) => {
  for (const table of ['public.platform_migrations', 'platform_migrations', '', undefined]) {
    refused(moduleDir(t, { ...contract, table }), /expected private\.platform_migrations/);
  }
  for (const sql of [
    ledgerSql.replaceAll('private.platform_migrations', 'private.other_migrations'),
    ledgerSql.replace('CREATE TABLE IF NOT EXISTS', 'CREATE TABLE'),
    ledgerSql + 'CREATE TABLE IF NOT EXISTS public.extra (id int);\n',
    ledgerSql + 'CREATE UNLOGGED TABLE public.extra (id int);\n',
    '-- CREATE TABLE IF NOT EXISTS private.platform_migrations (\nSELECT 1;\n',
  ]) refused(moduleDir(t, contract, sql), /must create exactly private\.platform_migrations/);
});

test('paths that leave the module directory, or are not plain .sql paths, are refused', (t) => {
  for (const file of ['../platform-migrations.sql', 'provisioning/../../outside.sql', '/etc/ledger.sql', './provisioning/platform-migrations.sql',
    'provisioning//platform-migrations.sql', 'provisioning\\platform-migrations.sql', '~/ledger.sql', 'file:///tmp/ledger.sql',
    'https://example.com/ledger.sql', 'provisioning/$(id).sql', 'provisioning/a b.sql', 'provisioning/platform-migrations.sql\n',
    'provisioning/platform-migrations.txt', 'provisioning', '', 7, null, undefined, [LEDGER]]) {
    refused(moduleDir(t, { ...contract, file }), /unsafe provisioningLedger file/);
  }
});

test('links and directories are refused, even with a valid name', (t) => {
  const outside = temporary(t);
  writeFileSync(join(outside, 'platform-migrations.sql'), ledgerSql);
  const file = moduleDir(t, contract, null);
  symlinkSync(join(outside, 'platform-migrations.sql'), join(file, LEDGER));
  refused(file, /reached through a link/);
  const directory = moduleDir(t, { ...contract, file: 'linked/platform-migrations.sql' }, null);
  symlinkSync(outside, join(directory, 'linked'));
  refused(directory, /reached through a link/);
  const notAFile = moduleDir(t, contract, null);
  mkdirSync(join(notAFile, LEDGER));
  refused(notAFile, /not a regular file/);
});

test('transaction control and psql commands in the fragment are refused; the same words in comments and strings are not', (t) => {
  for (const extra of ['BEGIN;', 'COMMIT;', 'SELECT 1; commit;', 'start transaction;', 'ROLLBACK;', 'SAVEPOINT a;', 'END;']) {
    refused(moduleDir(t, contract, ledgerSql + extra + '\n'), /transaction control/);
  }
  for (const extra of ['\\i other.sql', 'SELECT 1 \\gexec', '\\connect other']) {
    refused(moduleDir(t, contract, ledgerSql + extra + '\n'), /psql meta-command/);
  }
  const fine = checker('check', moduleDir(t, contract, ledgerSql + "-- COMMIT; \\q\nSELECT 'it''s; COMMIT; \\x';\n"));
  assert.equal(fine.code, 0, fine.stderr);
});

test('the ledger file is not a migration: the install plan and the emitted stream are unchanged', () => {
  const plan = run('bash', ['scripts/db/install-plan.sh']);
  assert.equal(plan.code, 0, plan.stderr);
  // "<module>|<version>|<path>", the baseline first, then later migrations.
  const migrations = readdirSync('supabase/migrations').sort().filter((f) => /^\d{14}_/.test(f) && f.slice(0, 14) > '20261220002000');
  assert.equal(plan.stdout, ['access|20261220002000|supabase/baseline/access.sql',
    ...migrations.map((f) => `access|${f.slice(0, 14)}|supabase/migrations/${f}`)].join('\n') + '\n');
  // Consumers hash this stream; it has never carried the ledger.
  const stream = run('bash', ['scripts/db/emit-install.sh']);
  assert.equal(stream.code, 0, stream.stderr);
  const files = plan.stdout.trim().split('\n').map((l) => readFileSync(l.split('|')[2], 'utf8') + '\n').join('');
  assert.ok(stream.stdout === files, 'the stream is the plan files, in order, and nothing else');
  assert.ok(!/(create table|insert into)[^;]*platform_migrations/i.test(stream.stdout));
});

test('a clean distribution holds every provisioning file and works on its own', (t) => {
  const dir = temporary(t);
  const listed = run('bash', ['scripts/db/distribution.sh']).stdout.trim().split('\n');
  const copied = run('bash', ['scripts/db/distribution.sh', dir]);
  assert.equal(copied.code, 0, copied.stderr);
  const present = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort();
  assert.deepEqual(present, [...listed].sort());
  for (const file of ['supabase/module.json', 'supabase/' + LEDGER, 'supabase/baseline/access.sql', 'scripts/db/ledger-contract.mjs']) {
    assert.ok(present.includes(file), file);
  }
  // Same answers as the repository, from nothing but the copied files.
  for (const args of [['bash', 'scripts/db/install-plan.sh'], ['bash', 'scripts/db/emit-install.sh'], ['bash', 'scripts/db/distribution.sh'],
    ['node', 'scripts/db/ledger-contract.mjs', 'check'], ['node', 'scripts/db/auth-config.mjs', 'validate', 'tests/fixtures/installations/example.json'],
    ['node', 'scripts/db/auth-config.mjs', 'desired', 'tests/fixtures/installations/example.json']]) {
    const here = run(args[0], args.slice(1)), there = run(args[0], args.slice(1), { cwd: dir });
    assert.equal(there.code, 0, args.join(' ') + there.stderr);
    assert.equal(there.stdout, here.stdout, args.join(' '));
  }
  // The guards travel with it.
  const hosted = (project: string) => {
    const base = JSON.parse(readFileSync('tests/fixtures/installations/example.json', 'utf8'));
    const file = join(temporary(t), 'installation.json');
    writeFileSync(file, JSON.stringify({ ...base, project_ref: project }));
    return run('bash', ['scripts/db/access-hosted.sh', 'provision', '--config', file, '--confirm', project], { cwd: dir });
  };
  assert.match(hosted('uzgomevojvzdzfunjhdr').stderr, /is protected/);
  assert.match(hosted(ref).stderr, /Set ACCESS_DB_URL/);
  // Copying over existing files is refused.
  assert.match(run('bash', ['scripts/db/distribution.sh', dir]).stderr, /empty directory/);
});

test('the hosted provisioner refuses a broken contract before it connects', (t) => {
  const dir = temporary(t);
  assert.equal(run('bash', ['scripts/db/distribution.sh', dir]).code, 0);
  const config = 'tests/fixtures/installations/example.json';
  const manifest = JSON.parse(readFileSync(join(dir, 'supabase/module.json'), 'utf8'));
  const provision = () => ['plan', 'provision'].map((command) =>
    // Without ACCESS_DB_URL: reaching the connection step would name it.
    run('bash', ['scripts/db/access-hosted.sh', command, '--config', config, '--confirm', ref], { cwd: dir }));
  const expect = (message: RegExp) => {
    for (const r of provision()) {
      assert.equal(r.code, 1);
      assert.match(r.stderr, message);
      assert.match(r.stderr, /Nothing was changed/);
      assert.doesNotMatch(r.stderr, /ACCESS_DB_URL/);
    }
  };
  const write = (provisioningLedger: unknown) =>
    writeFileSync(join(dir, 'supabase/module.json'), JSON.stringify({ ...manifest, provisioningLedger }));
  write({ ...contract, version: 2 });
  expect(/unsupported provisioningLedger version 2/);
  write({ ...contract, file: '../tests/security.sql' });
  expect(/unsafe provisioningLedger file/);
  write(contract);
  rmSync(join(dir, 'supabase', LEDGER));
  expect(/missing ledger file/);
  cpSync(join('supabase', LEDGER), join(dir, 'supabase', LEDGER));
  for (const r of provision()) assert.match(r.stderr, /Set ACCESS_DB_URL/);
});
