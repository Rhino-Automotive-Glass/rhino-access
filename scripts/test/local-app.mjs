#!/usr/bin/env node
// Local test entry point: one Access build for one installation, served on a
// loopback origin against an already provisioned disposable project, and
// optionally checked with the browser smoke suite (tests/browser).
//
//   node scripts/test/local-app.mjs --target <target> --customer <id> --origin http://localhost:<port>
//        [--stock-url http://localhost:<port>] [--brand <file>] [--check | --serve | --smoke]
//        [--peer <peer.json>] [--expect-stock-card] [--keep]
//
//   --target access-local:a|b          Access's own stack (npm run db:start)
//            platform:<abs>/.local/<customer>/owner.json   a Platform customer;
//            its keys come from ACCESS_TEST_ANON_KEY / ACCESS_TEST_SERVICE_ROLE_KEY
//   --check   only verify the target and the settings (default)
//   --serve   build and serve until interrupted; writes a peer file for --peer
//   --smoke   build, serve, run the smoke suite, stop; needs SMOKE_ADMIN_EMAIL
//             and SMOKE_ADMIN_PASSWORD (a synthetic administrator)
//   --brand   KEY=value lines, NEXT_PUBLIC_BRAND_* only
//
// It never loads, resets or seeds the project, refuses remote and unproven
// targets, never reuses a port that something already listens on, builds in
// a fresh temporary copy (no .env file, only the variables below) and stops
// only the server it started. `npm run dev` and `npm start` are unaffected.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessLocalTarget, checkKeys, checkOrigins, loopbackOrigin, platformTarget, TargetError } from './target.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const log = (message) => process.stderr.write(`local-app: ${message}\n`);
const die = (message) => { log(message); process.exit(1); };

function parseArgs(argv) {
  const opts = { mode: 'check' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => { const v = argv[++i]; if (v === undefined) die(`${arg} needs a value`); return v; };
    switch (arg) {
      case '--target': opts.target = value(); break;
      case '--customer': opts.customer = value(); break;
      case '--origin': opts.origin = value(); break;
      case '--stock-url': opts.stock = value(); break;
      case '--brand': opts.brand = value(); break;
      case '--peer': opts.peer = value(); break;
      case '--check': case '--serve': case '--smoke': opts.mode = arg.slice(2); break;
      case '--expect-stock-card': opts.expectStockCard = true; break;
      case '--keep': opts.keep = true; break;
      default: die(`unknown argument ${arg}`);
    }
  }
  return opts;
}

const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function resolveTarget(spec) {
  if (spec?.startsWith('access-local:')) return accessLocalTarget(spec.slice('access-local:'.length), { run });
  if (spec?.startsWith('platform:')) {
    return platformTarget(spec.slice('platform:'.length), {
      run,
      fs: { exists: existsSync, realpath: realpathSync, read: (p) => readFileSync(p, 'utf8') },
      keys: { anon: process.env.ACCESS_TEST_ANON_KEY, service: process.env.ACCESS_TEST_SERVICE_ROLE_KEY },
    });
  }
  throw new TargetError('--target must be access-local:<a|b> or platform:<owner.json>; remote projects are never targets');
}

function brandVars(file) {
  if (!file) return {};
  const vars = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const m = line.match(/^(NEXT_PUBLIC_BRAND_[A-Z_]+)=(.*)$/);
    if (!m) die(`${file}: only NEXT_PUBLIC_BRAND_* lines are allowed`);
    vars[m[1]] = m[2];
  }
  return vars;
}

function portFree(port) {
  return Promise.all(['127.0.0.1', '::1'].map((host) => new Promise((resolve) => {
    const server = createServer();
    server.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL'));
    server.listen(port, host, () => server.close(() => resolve(true)));
  }))).then((all) => all.every(Boolean));
}

/** A fresh copy of the app's sources with a cloned node_modules; never .env files or builds. */
function isolatedCopy(label) {
  const dir = mkdtempSync(join(tmpdir(), `access-app-${label}-`));
  const skip = new Set(['node_modules', '.next', '.git', '.supabase-local', '.vercel', 'coverage']);
  for (const name of readdirSync(ROOT)) {
    if (skip.has(name) || name.startsWith('.env') || name.startsWith('.next')) continue;
    cpSync(join(ROOT, name), join(dir, name), { recursive: true, filter: (src) => !/\/\.env[^/]*$/.test(src) });
  }
  // Copy-on-write clone where the file system supports it (APFS, btrfs, XFS).
  const clone = process.platform === 'darwin' ? ['-cR'] : ['-R', '--reflink=auto'];
  execFileSync('cp', [...clone, join(ROOT, 'node_modules'), join(dir, 'node_modules')]);
  return dir;
}

function childEnv(vars) {
  return { PATH: process.env.PATH, HOME: process.env.HOME, NEXT_TELEMETRY_DISABLED: '1', ...vars };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let target;
  try {
    if (!opts.customer) throw new TargetError('--customer is required');
    const origin = loopbackOrigin(opts.origin, '--origin');
    const stock = opts.stock ? loopbackOrigin(opts.stock, '--stock-url') : null;
    target = resolveTarget(opts.target);
    checkOrigins(target, { access: origin, stock });
    await checkKeys(target);
  } catch (e) {
    if (e instanceof TargetError) die(e.message);
    throw e;
  }
  const origin = opts.origin;
  const port = Number(new URL(origin).port);
  const appVars = {
    NEXT_PUBLIC_CUSTOMER_ID: opts.customer,
    NEXT_PUBLIC_SITE_URL: origin,
    NEXT_PUBLIC_ACCESS_URL: origin,
    ...(opts.stock ? { NEXT_PUBLIC_STOCK_URL: opts.stock } : {}),
    NEXT_PUBLIC_SUPABASE_URL: target.url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: target.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: target.serviceKey,
    ...brandVars(opts.brand),
  };
  log(`target ${target.kind}:${target.name} verified (${target.url}); ${opts.customer} on ${origin}${opts.stock ? ` with Stock ${opts.stock}` : ', Access only'}`);
  if (opts.mode === 'check') return;
  if (opts.mode === 'smoke' && (!process.env.SMOKE_ADMIN_EMAIL || !process.env.SMOKE_ADMIN_PASSWORD)) {
    die('--smoke needs SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD (a synthetic administrator of the target)');
  }
  if (!(await portFree(port))) die(`port ${port} is in use: refusing to reuse a server this run did not start`);

  const dir = isolatedCopy(`${opts.customer}-${port}`);
  let server;
  const cleanup = () => {
    if (server && server.exitCode === null) {
      try { process.kill(-server.pid, 'SIGTERM'); } catch { /* already stopped */ }
    }
    if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('SIGTERM', () => { cleanup(); process.exit(143); });
  try {
    log(`building in ${dir}`);
    try {
      execFileSync('npx', ['next', 'build'], { cwd: dir, env: childEnv(appVars), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      process.stderr.write(String(e.stdout ?? '').split('\n').slice(-30).join('\n'));
      throw new Error('build failed');
    }
    // A second check right before binding: nothing may have taken the port meanwhile.
    if (!(await portFree(port))) throw new Error(`port ${port} was taken during the build`);
    server = spawn('npx', ['next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: dir, env: childEnv(appVars), stdio: ['ignore', 'ignore', 'pipe'], detached: true,
    });
    for (let i = 0; ; i++) {
      if (server.exitCode !== null) throw new Error('the server stopped while starting');
      try { if ((await fetch(`${origin}/login`)).status === 200) break; } catch { /* not yet */ }
      if (i > 120) throw new Error('the server did not answer within 60 s');
      await new Promise((r) => setTimeout(r, 500));
    }
    log(`serving ${origin} (pid ${server.pid})`);
    const peerFile = join(dir, 'peer.json');
    writeFileSync(peerFile, JSON.stringify({
      access: origin, customer: opts.customer, mail: target.mail,
      adminEmail: process.env.SMOKE_ADMIN_EMAIL ?? null, adminPassword: process.env.SMOKE_ADMIN_PASSWORD ?? null,
    }));
    chmodSync(peerFile, 0o600);

    if (opts.mode === 'serve') {
      log(`peer file: ${peerFile} (deleted when this stops)`);
      await new Promise((resolve) => server.on('exit', resolve));
      return;
    }
    const smokeEnv = {
      SMOKE_ACCESS_URL: origin, SMOKE_CUSTOMER: opts.customer, SMOKE_MAIL_URL: target.mail,
      SMOKE_ADMIN_EMAIL: process.env.SMOKE_ADMIN_EMAIL, SMOKE_ADMIN_PASSWORD: process.env.SMOKE_ADMIN_PASSWORD,
      SMOKE_PRODUCT_NAME: appVars.NEXT_PUBLIC_BRAND_NAME ? `${appVars.NEXT_PUBLIC_BRAND_NAME} Access` : 'Access',
      ...(opts.stock ? { SMOKE_STOCK_URL: opts.stock } : {}),
      ...(opts.expectStockCard ? { SMOKE_EXPECT_STOCK_CARD: '1' } : {}),
      ...(opts.peer ? { SMOKE_PEER_FILE: opts.peer } : {}),
      ...(process.env.SMOKE_CHROME ? { SMOKE_CHROME: process.env.SMOKE_CHROME } : {}),
    };
    const result = await new Promise((resolve) => {
      const smoke = spawn(process.execPath, ['--test', '--test-concurrency=1', join(ROOT, 'tests/browser/smoke.test.mjs')],
        { cwd: ROOT, env: childEnv(smokeEnv), stdio: 'inherit' });
      smoke.on('exit', resolve);
    });
    process.exitCode = result === 0 ? 0 : 1;
  } finally {
    cleanup();
  }
}

main().catch((e) => die(e.message));
