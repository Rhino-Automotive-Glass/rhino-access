// Owner checks for the local app test entry point (scripts/test/local-app.mjs).
//
// A target is a disposable local Supabase project that the tests may write
// to. It is accepted only when its owner proves it is disposable:
//
//   access-local:<a|b>   Access's own stacks. scripts/db/access-db.sh env
//                        checks the container's project and workdir labels,
//                        port and database marker before printing anything.
//   platform:<owner.json> A Platform (brilliant-platform-database) local
//                        customer. The evidence file, its config hash, the
//                        database and gateway containers and the database
//                        marker must all agree. The keys come from
//                        ACCESS_TEST_ANON_KEY / ACCESS_TEST_SERVICE_ROLE_KEY
//                        and are checked against that gateway.
//
// Anything else (a URL, a hosted project, a missing or partial evidence file)
// is refused. Nothing is written by this module; it only reads and checks.
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join } from 'node:path';

export class TargetError extends Error {}
const fail = (message) => { throw new TargetError(message); };

/** http://localhost:<port>, the only app origin the local tests use. */
export function loopbackOrigin(value, label) {
  if (typeof value !== 'string' || !/^http:\/\/localhost:[1-9][0-9]{0,4}$/.test(value) || Number(value.split(':')[2]) > 65535) {
    fail(`${label} must be http://localhost:<port>`);
  }
  return value;
}

const sha = (s) => createHash('sha256').update(s).digest('hex');

/** Platform's port base for a customer (brilliant-platform-database src/local.ts). */
export function platformPortBase(customer) {
  return 60000 + (Number.parseInt(sha(customer).slice(0, 5), 16) % 500) * 10;
}

function parseExports(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^export ([A-Z_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2];
    if (/^'.*'$/.test(v)) v = v.slice(1, -1);
    if (/[\\$`"' ]/.test(v)) fail(`unexpected quoting for ${m[1]}`);
    out[m[1]] = v;
  }
  return out;
}

/** The Auth URLs a stack's config.toml allows: its Site URL and redirect list. */
export function authUrls(toml) {
  const site = toml.match(/^site_url = "([^"]*)"$/m)?.[1];
  const list = toml.match(/^additional_redirect_urls = \[([^\]]*)\]$/m)?.[1] ?? '';
  const redirects = [...list.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  return { site, redirects };
}

function section(toml, name) {
  const m = toml.match(new RegExp(`^\\[${name.replace('.', '\\.')}\\]\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm'));
  return m?.[1] ?? '';
}

const ACCESS_LOCAL = {
  a: { url: 'http://127.0.0.1:57321', mail: 'http://127.0.0.1:57324' },
  b: { url: 'http://127.0.0.1:57421', mail: 'http://127.0.0.1:57424' },
};

/**
 * Access's own stack, checked by access-db.sh. `run(cmd, args)` returns
 * stdout and throws on a non-zero exit.
 */
export function accessLocalTarget(name, { run }) {
  const known = ACCESS_LOCAL[name];
  if (!known) fail('access-local target must be a or b');
  let out;
  try {
    out = run('bash', ['scripts/db/access-db.sh', 'env', '--env', name]);
  } catch {
    fail(`access-db.sh refused environment ${name}: start it with npm run db:start -- --env ${name}`);
  }
  const env = parseExports(out);
  if (env.NEXT_PUBLIC_SUPABASE_URL !== known.url) fail(`environment ${name} is not on ${known.url}`);
  for (const key of ['NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SITE_URL']) {
    if (!env[key]) fail(`environment ${name} did not report ${key}`);
  }
  const site = loopbackOrigin(env.NEXT_PUBLIC_SITE_URL, `environment ${name}'s Site URL`);
  const redirects = [`${site}/auth/callback`, ...(env.NEXT_PUBLIC_STOCK_URL ? [`${env.NEXT_PUBLIC_STOCK_URL}/auth/callback`] : [])];
  return {
    kind: 'access-local', name, url: known.url, mail: known.mail,
    anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY,
    site, redirects,
  };
}

/**
 * A Platform local customer. `fs` provides realpath/read/exists, `run`
 * runs docker. The keys are the operator's, never read from Platform files.
 */
export function platformTarget(file, { run, fs, keys }) {
  if (!isAbsolute(file) || basename(file) !== 'owner.json') fail('platform target must be the absolute path of an owner.json');
  const work = dirname(file);
  const customer = basename(work);
  if (basename(dirname(work)) !== '.local') fail('owner.json must be in <platform>/.local/<customer>/');
  if (!fs.exists(file) || fs.realpath(file) !== file) fail('owner.json is missing or reached through a link');
  let o;
  try { o = JSON.parse(fs.read(file)); } catch { fail('owner.json is not valid JSON'); }
  if (!o || o.customer !== customer || o.work !== work || !/^brilliant-1c-[a-f0-9]{8}-[a-f0-9]{12}$/.test(o.project ?? '')
    || !/^[a-f0-9]{48}$/.test(o.token ?? '') || !/^[a-f0-9]{64}$/.test(o.config ?? '') || o.base !== platformPortBase(customer)
    || (o.container !== undefined && !/^[a-f0-9]{64}$/.test(o.container))) {
    fail('owner.json is incomplete or does not describe this directory');
  }
  const conf = join(work, 'supabase', 'config.toml');
  if (!fs.exists(conf) || fs.realpath(conf) !== conf) fail('the customer has no config.toml');
  const toml = fs.read(conf);
  if (sha(toml) !== o.config || !toml.startsWith(`project_id = "${o.project}"\n`)) fail('config.toml does not match owner.json');

  const inspect = (name) => {
    let c;
    try { c = JSON.parse(run('docker', ['inspect', name]))[0]; } catch { fail(`${name} is not running`); }
    if (!c?.State?.Running || c.Name !== '/' + name || c.Config?.Labels?.['com.supabase.cli.project'] !== o.project
      || c.Config?.Labels?.['com.supabase.cli.workdir'] !== work) fail(`${name} does not belong to ${o.project}`);
    return c;
  };
  const db = inspect(`supabase_db_${o.project}`);
  const dbPorts = db.HostConfig?.PortBindings?.['5432/tcp'];
  if (dbPorts?.length !== 1 || dbPorts[0].HostPort !== String(o.base + 2)) fail('database port mismatch');
  if (o.container && o.container !== db.Id) fail('database container is not the recorded one');
  const kong = inspect(`supabase_kong_${o.project}`);
  const apiPorts = kong.HostConfig?.PortBindings?.['8000/tcp'];
  if (apiPorts?.length !== 1 || apiPorts[0].HostPort !== String(o.base + 1)) fail('API port mismatch');

  const psql = (sql) => run('docker', ['exec', `supabase_db_${o.project}`, 'psql', '-X', '-At', '-U', 'postgres', '-d', 'postgres', '-c', sql]).trim();
  const marker = `brilliant-platform-database disposable ${o.project} ${o.token}`;
  if (psql(`SELECT COALESCE(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = 'postgres'`) !== marker) {
    fail('database marker does not match owner.json');
  }
  if (o.system && psql('SELECT system_identifier FROM pg_control_system()') !== String(o.system)) fail('database system identifier changed');

  const mailPort = section(toml, 'inbucket').match(/^port = (\d+)$/m)?.[1] ?? section(toml, 'local_smtp').match(/^port = (\d+)$/m)?.[1];
  if (!mailPort) fail('the customer has no local mail catcher');
  if (!keys.anon || !keys.service) fail('set ACCESS_TEST_ANON_KEY and ACCESS_TEST_SERVICE_ROLE_KEY to the customer\'s local keys');
  const { site, redirects } = authUrls(toml);
  return {
    kind: 'platform', name: customer, url: `http://127.0.0.1:${o.base + 1}`, mail: `http://127.0.0.1:${mailPort}`,
    anonKey: keys.anon, serviceKey: keys.service, site: loopbackOrigin(site, `${customer}'s Site URL`),
    redirects: [...new Set([`${site}/auth/callback`, ...redirects])],
  };
}

/** Proves the keys belong to the target's Auth: anon reads settings, only service lists users. */
export async function checkKeys(target, fetchImpl = fetch) {
  const call = (path, key) => fetchImpl(`${target.url}/auth/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if ((await call('settings', target.anonKey)).status !== 200) fail('the anon key is not this project\'s');
  if ((await call('admin/users?per_page=1', target.serviceKey)).status !== 200) fail('the service key is not this project\'s');
  if ((await call('admin/users?per_page=1', target.anonKey)).status === 200) fail('the anon key has admin rights');
}

/**
 * The app origins must be ones the target's Auth sends links to.
 * @param {{ name: string, redirects: string[] }} target
 * @param {{ access: string, stock?: string | null }} origins
 */
export function checkOrigins(target, { access, stock }) {
  if (!target.redirects.includes(`${access}/auth/callback`)) {
    fail(`${target.name}'s Auth does not allow ${access}/auth/callback: start it with that Access URL`);
  }
  if (stock && !target.redirects.includes(`${stock}/auth/callback`)) fail(`${target.name}'s Auth does not allow ${stock}/auth/callback`);
}
