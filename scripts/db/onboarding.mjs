#!/usr/bin/env node
// Checks the setup of a customer's Access offline, from a Platform deployment
// v1 file, and converts it into the installation file of access-hosted.sh.
// Never connects, never reads an environment variable, never writes a file.
//
//   onboarding.mjs check   --deployment <v1.json> [--operator <inputs.json>]
//                          [--previous <v1.json>] [--installer platform|access]
//       Prints one JSON report (contract "access-onboarding", version 1).
//       Exit status: 0 ready, 3 incomplete (inputs missing), 2 refused.
//       --previous is the deployment as it was: the report then says what
//       changes, for instance when Stock is added to an Access-only customer.
//       --installer says who installs the database (default platform). Access's
//       own runner installs Access alone.
//   onboarding.mjs convert --deployment <v1.json> [--operator <inputs.json>]
//       Prints the installation file. Generate it; never edit it by hand.
//   onboarding.mjs files
//       The files this script needs to run from a copy.
//
// The deployment file stays the source of truth. A deployment may state its mail
// account itself (`mail`); the operator inputs hold it only while it does not.
// They name the deployment they belong to, never repeat one of its fields and
// never carry a secret.
// Mapping, report and examples: docs/platform/phase-4b-handoff.md.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appEnv, ConfigError, desired, isPublicHost, isRhinoHost, renderTemplates, validate } from './auth-config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROTECTED = 'scripts/db/protected-projects';
const FILES = ['scripts/db/auth-config.mjs', 'scripts/db/onboarding.mjs', PROTECTED,
  ...['confirmation.html', 'email_change.html', 'invite.html', 'magic_link.html', 'recovery.html', 'subjects.json']
    .map((name) => `supabase/auth-templates/${name}`)];
const EXIT = { ready: 0, incomplete: 3, refused: 2 };

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** Collects problems instead of stopping at the first. Messages never repeat a value that may be a secret. */
class Problems {
  list = [];
  add(code, field, message) { this.list.push({ code, field, message }); return undefined; }
  keys(value, allowed, field, code = 'deployment-field') {
    if (!isObject(value)) { this.add(code, field, 'must be an object'); return false; }
    const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
    if (unknown.length) this.add(code, field, `unknown field ${unknown.join(', ')}`);
    return !unknown.length;
  }
}

function readJson(path, field, problems) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) { return problems.add('unreadable', field, `cannot read the file (${e.code})`); }
  try { return JSON.parse(text); } catch { return problems.add('unreadable', field, 'is not valid JSON'); }
}

/** Project refs nobody may set up from here, the project this repository is linked to included. */
function protectedProjects() {
  const refs = readFileSync(join(ROOT, PROTECTED), 'utf8').split('\n')
    .map((line) => line.trim().split(/\s+/)[0]).filter((ref) => ref && !ref.startsWith('#'));
  const linked = join(ROOT, 'supabase/.temp/project-ref');
  if (existsSync(linked)) refs.push(readFileSync(linked, 'utf8').trim());
  if (!refs.length) throw new Error(`${PROTECTED} lists no project`);
  return refs;
}

/** An app's origin exactly as a browser shows it: no path, slash, port or wildcard on a hosted one. */
function origin(value, field, local, problems) {
  if (typeof value !== 'string') return problems.add('origin', field, 'an origin is required');
  let url;
  try { url = new URL(value); } catch { return problems.add('origin', field, 'is not an origin'); }
  if (isRhinoHost(url.hostname)) return problems.add('rhino-protected', field, 'is a Rhino address');
  const exact = url.origin === value;
  const allowed = local ? /^http:\/\/localhost:[1-9]\d{0,4}$/.test(value) : url.protocol === 'https:' && !url.port && isPublicHost(url.hostname);
  if (!exact || !allowed) {
    return problems.add('origin', field, local ? 'must be http://localhost:<port>'
      : 'must be exactly https://<public host name>, without path, slash, port or wildcard');
  }
  return value;
}

// The mail account: the installation file's key, by the operator inputs' name
// and by the deployment's.
const SMTP = { host: 'host', port: 'port', user: 'user', adminEmail: 'admin_email', senderName: 'sender_name' };
const MAIL = { host: 'host', port: 'port', user: 'user', sender: 'admin_email', senderName: 'sender_name' };
const looksSecret = (key) => /pass|secret|token|key/i.test(key);

/** The part of a deployment that concerns Access, checked. Platform checks the rest. */
function readDeployment(d, problems) {
  if (!isObject(d)) return problems.add('unreadable', 'deployment', 'must be a JSON object');
  if (d.deploymentVersion !== 1) return problems.add('deployment-version', 'deploymentVersion', 'only deployment version 1 is supported');
  let shape = problems.keys(d, ['deploymentVersion', 'installation', 'environment', 'supabase', 'auth', 'mail', 'apps', 'admin'], 'deployment');
  for (const [field, value, allowed] of [
    ['installation', d.installation, ['id', 'name', 'compatibility', 'website']],
    ['environment', d.environment, ['name', 'kind']],
    ['supabase', d.supabase, ['project', 'url', 'anonKey', 'serviceRoleKey', 'smtp']],
    ['auth', d.auth, ['cookieMode', 'cookieDomain']],
    ['admin', d.admin, ['email']],
    ['apps', d.apps, ['access', 'stock']],
    ['apps.access', d.apps?.access, ['origin', 'vercelProject', 'inviteApp', 'branding']],
    ['apps.stock', d.apps?.stock, ['enabled', 'origin', 'productSource', 'vercelProject', 'labelOrigin', 'branding']],
  ]) shape = problems.keys(value, allowed, field) && shape;
  if (d.apps?.access?.branding !== undefined) {
    shape = problems.keys(d.apps.access.branding, ['profile', 'name', 'organization', 'logo', 'authBackground'], 'apps.access.branding') && shape;
  }
  if (d.mail !== undefined) {
    for (const key of Object.keys(isObject(d.mail) ? d.mail : {}).filter(looksSecret)) {
      problems.add('secret-reference', `mail.${key}`, 'secrets never go in a file: supabase.smtp refers to the password');
    }
    shape = problems.keys(d.mail, Object.keys(MAIL), 'mail') && shape;
  }
  if (!shape) return undefined;

  const { installation, environment, supabase, auth, mail, apps, admin } = d;
  if (!['local', 'preview', 'production'].includes(environment.kind)) problems.add('deployment-field', 'environment.kind', 'must be local, preview or production');
  const local = environment.kind === 'local';
  if (typeof environment.name !== 'string') problems.add('deployment-field', 'environment.name', 'is required');
  if (installation.id === 'rhino') problems.add('rhino-protected', 'installation.id', 'the existing Rhino installation is changed by hand, never set up from here');
  if (installation.compatibility !== undefined) problems.add('rhino-protected', 'installation.compatibility', 'only the existing Rhino installation has a compatibility mode');
  if (apps.access.branding?.profile !== undefined) problems.add('rhino-protected', 'apps.access.branding.profile', 'brand profiles belong to the Rhino installation');

  // The project, and references instead of its secrets.
  const project = supabase.project;
  if (local) {
    if (project !== 'local') problems.add('deployment-field', 'supabase.project', 'a local target uses project local');
  } else if (typeof project !== 'string' || !/^[a-z]{20}$/.test(project)) {
    problems.add('deployment-field', 'supabase.project', 'must be a Supabase project ref (20 lowercase letters)');
  } else {
    if (protectedProjects().includes(project)) problems.add('project-protected', 'supabase.project', `is protected (${PROTECTED}): changes there are made by hand`);
    let url;
    try { url = new URL(supabase.url); } catch { /* reported below */ }
    if (!url || url.origin !== supabase.url || url.protocol !== 'https:' || url.port || !isPublicHost(url.hostname)) {
      problems.add('origin', 'supabase.url', 'must be the project\'s https origin');
    } else if (/\.supabase\.(co|in)$/.test(url.hostname) && url.hostname !== `${project}.supabase.co`) {
      problems.add('project-mismatch', 'supabase.url', 'belongs to another project than supabase.project');
    } else if (isRhinoHost(url.hostname)) problems.add('rhino-protected', 'supabase.url', 'is a Rhino address');
    for (const key of ['anonKey', 'serviceRoleKey', 'smtp']) {
      if (typeof supabase[key] !== 'string' || !/^secret:\/\/[a-z0-9-]+(\/[a-z0-9._-]+){2,}$/.test(supabase[key])) {
        problems.add('secret-reference', `supabase.${key}`, 'must be a reference (secret://store/path), never the value');
      }
    }
    if (new Set([supabase.anonKey, supabase.serviceRoleKey, supabase.smtp]).size < 3) {
      problems.add('secret-reference', 'supabase', 'each secret needs a reference of its own');
    }
  }

  const access = origin(apps.access.origin, 'apps.access.origin', local, problems);
  if (typeof apps.stock.enabled !== 'boolean') problems.add('deployment-field', 'apps.stock.enabled', 'must be true or false');
  let stock = null;
  if (apps.stock.enabled) {
    stock = origin(apps.stock.origin, 'apps.stock.origin', local, problems) ?? null;
    if (stock && stock === access) problems.add('origin', 'apps.stock.origin', 'must differ from Access\'s');
  }
  const inviteApp = apps.access.inviteApp ?? 'access';
  if (inviteApp !== 'access' && !(inviteApp === 'stock' && apps.stock.enabled === true)) {
    problems.add('invite-app', 'apps.access.inviteApp', 'must be access, or stock when Stock is enabled');
  }
  if (auth.cookieMode === undefined) problems.add('cookies', 'auth.cookieMode', 'must be stated: host-only, or shared with a dedicated domain');
  // Only the deployment knows the public website; the installation file does not.
  if (installation.website !== undefined && typeof auth.cookieDomain === 'string') {
    let host = '';
    try { host = new URL(installation.website).hostname; } catch { problems.add('origin', 'installation.website', 'is not an origin'); }
    if (host === auth.cookieDomain || host.endsWith(`.${auth.cookieDomain}`)) {
      problems.add('cookies', 'auth.cookieDomain', 'must not contain the public website');
    }
  }
  if (typeof admin.email !== 'string') problems.add('first-admin', 'admin.email', 'is required');
  if (mail && local) problems.add('deployment-field', 'mail', 'is a hosted setting: the local stack captures its mail');
  for (const key of mail && !local ? Object.keys(MAIL) : []) {
    if (mail[key] === undefined || mail[key] === '') problems.add('smtp', `mail.${key}`, 'is required');
  }

  const brand = apps.access.branding ?? {};
  const branding = Object.fromEntries([['name', brand.name], ['organization', brand.organization], ['logo', brand.logo],
    ['auth_background', brand.authBackground]].filter(([, value]) => value !== undefined));
  return {
    key: `${installation.id}@${environment.name}`, local, project, secrets: supabase,
    file: {
      project_ref: local ? 'local-a' : project, // for a local target only auth-config.mjs's word for "local"
      customer_id: installation.id,
      environment: environment.name,
      // The mail templates serve every app of the project, so they carry the brand alone.
      product_name: brand.name ?? 'Access',
      access_url: access,
      ...(stock ? { stock_url: stock } : {}),
      redirect_urls: [access, ...(stock ? [stock] : [])].map((o) => `${o}/auth/callback`),
      first_admin_email: admin.email,
      cookie_mode: auth.cookieMode,
      ...(auth.cookieDomain === undefined ? {} : { cookie_domain: auth.cookieDomain }),
      invite_app: inviteApp,
      ...(Object.keys(branding).length ? { branding } : {}),
      ...(!local && supabase.url !== `https://${project}.supabase.co` ? { supabase_url: supabase.url } : {}),
      ...(mail && !local ? { smtp: Object.fromEntries(Object.entries(MAIL).map(([key, name]) => [name, mail[key]])) } : {}),
    },
    notUsed: [...(installation.name === undefined ? [] : ['installation.name']),
      ...(apps.access.vercelProject === undefined ? [] : ['apps.access.vercelProject']),
      ...['productSource', 'vercelProject', 'labelOrigin', 'branding'].filter((key) => apps.stock[key] !== undefined).map((key) => `apps.stock.${key}`)],
  };
}

const WHY = 'the deployment does not state its mail account (mail), only the reference of its password';

/** The inputs the deployment lacks. Returns the installation file's keys, and what is missing. */
function readOperator(o, deployment, problems) {
  const stated = !!deployment?.file.smtp;
  const missing = stated ? [] : Object.keys(SMTP).map((key, i) => ({ input: `smtp.${key}`, deploymentField: `mail.${Object.keys(MAIL)[i]}`, why: WHY }));
  if (o === undefined) return { missing, file: {} };
  if (!isObject(o)) { problems.add('unreadable', 'operator', 'must be a JSON object'); return { missing, file: {} }; }
  if (o.operatorInputsVersion !== 1) problems.add('operator-field', 'operator.operatorInputsVersion', 'only version 1 is supported');
  for (const key of Object.keys(o)) {
    if (!['operatorInputsVersion', 'deployment', 'smtp', 'emailRateLimitPerHour'].includes(key)) {
      problems.add('operator-field', `operator.${key}`, 'is not an operator input: the deployment file is the source of truth for everything it has');
    }
  }
  if (deployment && o.deployment !== deployment.key) {
    problems.add('environment-mismatch', 'operator.deployment', `these inputs are not for ${deployment.key}`);
  }
  if (stated && o.smtp !== undefined) {
    problems.add('operator-field', 'operator.smtp', 'the deployment states its mail account (mail): keep it there alone');
    return { missing, file: {} };
  }
  const smtp = o.smtp ?? {};
  if (!isObject(smtp)) { problems.add('operator-field', 'operator.smtp', 'must be an object'); return { missing, file: {} }; }
  for (const key of Object.keys(smtp)) {
    if (looksSecret(key)) problems.add('secret-reference', `operator.smtp.${key}`, 'secrets never go in a file: the runner reads ACCESS_SMTP_PASSWORD');
    else if (!(key in SMTP)) problems.add('operator-field', `operator.smtp.${key}`, 'unknown field');
  }
  const given = Object.entries(SMTP).filter(([key]) => smtp[key] !== undefined && smtp[key] !== '');
  return {
    missing: missing.filter(({ input }) => !given.some(([key]) => input === `smtp.${key}`)),
    file: {
      ...(stated ? {} : { smtp: Object.fromEntries(given.map(([key, name]) => [name, smtp[key]])) }),
      ...(o.emailRateLimitPerHour === undefined ? {} : { email_rate_limit_per_hour: o.emailRateLimitPerHour }),
    },
  };
}

// Where each key of the installation file comes from, for problems found there.
const SOURCES = {
  project_ref: ['deployment-field', 'supabase.project'], customer_id: ['deployment-field', 'installation.id'],
  environment: ['deployment-field', 'environment.name'], product_name: ['branding', 'apps.access.branding.name'],
  access_url: ['origin', 'apps.access.origin'], stock_url: ['origin', 'apps.stock.origin'], supabase_url: ['origin', 'supabase.url'],
  first_admin_email: ['first-admin', 'admin.email'], cookie_mode: ['cookies', 'auth.cookieMode'],
  cookie_domain: ['cookies', 'auth.cookieDomain'], invite_app: ['invite-app', 'apps.access.inviteApp'],
  'branding.name': ['branding', 'apps.access.branding.name'], 'branding.organization': ['branding', 'apps.access.branding.organization'],
  'branding.logo': ['branding', 'apps.access.branding.logo'], 'branding.auth_background': ['branding', 'apps.access.branding.authBackground'],
  ...Object.fromEntries(Object.entries(SMTP).map(([key, name]) => [`smtp.${name}`, ['smtp', `operator.smtp.${key}`]])),
  email_rate_limit_per_hour: ['smtp', 'operator.emailRateLimitPerHour'],
};
// Stands in for a mail account not given yet, so that the rest is still checked.
const PLACEHOLDER_SMTP = { host: 'smtp.invalid', port: 587, user: 'placeholder', admin_email: 'placeholder@smtp.invalid', sender_name: 'placeholder' };

function validated(file, local, mailStated, problems) {
  try {
    return validate(local ? file : { ...file, smtp: { ...PLACEHOLDER_SMTP, ...file.smtp } });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    let [code, field] = SOURCES[error.field] ?? ['installation-file', error.field];
    const key = Object.keys(MAIL).find((name) => mailStated && error.field === `smtp.${MAIL[name]}`);
    if (key) field = `mail.${key}`;
    return problems.add(/Rhino/.test(error.message) ? 'rhino-protected' : code, field, error.message);
  }
}

const envOf = (config) => Object.fromEntries(appEnv(config).trim().split('\n').map((line) => {
  const at = line.indexOf('=');
  return [line.slice(0, at), line.slice(at + 1)];
}));
const changed = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])]
  .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])).sort();

function compare(previous, now, problems) {
  if (previous.key !== now.key || previous.local !== now.local) {
    return problems.add('environment-mismatch', 'previous', `the previous deployment is ${previous.key}, not ${now.key}`);
  }
  if (previous.project !== now.project) {
    return problems.add('project-mismatch', 'previous.supabase.project', 'an installation keeps its Supabase project: its users and records live there');
  }
  if (previous.file.stock_url && !now.file.stock_url) {
    return problems.add('stock-removal', 'apps.stock.enabled', 'Stock is not removed from an installation. Hide it with: access-hosted.sh deactivate stock');
  }
  const settings = changed(previous.file, now.file);
  const accessEnv = changed(envOf(validate({ ...previous.file, smtp: PLACEHOLDER_SMTP })), envOf(validate({ ...now.file, smtp: PLACEHOLDER_SMTP })));
  const addsStock = !previous.file.stock_url && !!now.file.stock_url;
  return {
    kind: !settings.length ? 'none' : addsStock && settings.every((k) => ['redirect_urls', 'stock_url', 'invite_app'].includes(k)) ? 'add-stock' : 'update',
    settings, accessEnv, addsStock,
    movesFrom: previous.file.access_url === now.file.access_url ? null : previous.file.access_url,
    // The session cookie's name and scope come from these.
    everyoneSignsInAgain: settings.some((k) => ['access_url', 'cookie_mode', 'cookie_domain'].includes(k)),
  };
}

/** Who does what, in order. Exactly one owner installs the database. */
function steps(deployment, change, installer) {
  if (deployment.local) {
    return [{ id: 'install-database', owner: 'platform', writes: true, installsSchema: true,
      does: 'Platform provisions local targets itself, their mail settings included. Access\'s hosted runner does not apply.' }];
  }
  const { project, file } = deployment;
  const runner = (command, more = '') => `bash scripts/db/access-hosted.sh ${command} --config <installation.json>${more}`;
  const confirm = ` --confirm ${project}`;
  const fresh = !change;
  const stock = !!file.stock_url && (fresh || change.addsStock);
  const settings = change?.settings ?? [];
  const move = change?.movesFrom ? ` --replace-site-url ${change.movesFrom}` : '';
  const authChanges = fresh || ['access_url', 'redirect_urls', 'product_name', 'smtp'].some((k) => settings.includes(k));
  const list = [];
  const step = (id, owner, writes, more) => list.push({ id, owner, writes, ...more });
  if (fresh) {
    step('create-project', 'operator', true, { does: `Create the customer's own empty Supabase project for ${deployment.key}` });
    if (installer === 'access') step('install-database', 'access', true, { installsSchema: true, run: runner('provision', confirm) });
    else {
      step('install-database', 'platform', true, { installsSchema: true,
        does: `Apply the approved release: Access${stock ? ', then Stock without an application URL, so that it stays hidden until activate-stock' : ''}` });
    }
  } else if (stock) {
    step('install-stock', 'platform', true, { installsSchema: true, does: 'Add Stock\'s module to the same database, without an application URL. Access\'s files are not applied again.' });
  }
  if (move) step('move-access', 'access', true, { run: runner('activate access', `${confirm}${move}`) });
  if (authChanges) step('auth-apply', 'access', true, { run: runner('auth-apply', `${confirm}${move}`) });
  if (fresh || change.accessEnv.length) step('deploy-access', 'platform', true, { does: 'Build and deploy Access with apps.access.env and this project\'s keys. The service role key goes to the Access server only.' });
  if (fresh) {
    step('create-first-user', 'operator', true, { does: `In the project's Auth, create the user ${file.first_admin_email} with a confirmed address and a random password that nobody keeps. Do not send an invitation from the dashboard: its link does not reach Access's callback.` });
    step('first-admin', 'access', true, { run: runner('first-admin', ` --user-id <the new user's id>${confirm}`) });
    step('first-sign-in', 'operator', false, { does: `The administrator chooses a password through ${file.access_url}/forgot-password and signs in. This is also the first proof that mail is delivered.` });
  }
  if (stock) {
    step('deploy-stock', 'platform', true, { does: 'Build and deploy Stock with its own settings' });
    step('stock-health', 'platform', false, { does: 'Stock\'s health checks pass on its exact origin' });
    step('activate-stock', 'access', true, { run: runner('activate stock', confirm) });
  }
  if (list.length) {
    step('readiness', 'access', false, { run: runner('readiness') });
    if (file.stock_url || installer === 'platform') step('security', 'platform', false, { does: 'The combined security and drift checks of the whole database' });
    else step('security', 'access', false, { run: runner('verify') });
  }
  return list;
}

function check(options) {
  const problems = new Problems();
  const deployment = readDeployment(readJson(options.deployment, 'deployment', problems), problems);
  const inputs = options.operator === undefined ? undefined : readJson(options.operator, 'operator', problems);
  const operator = readOperator(options.operator === undefined ? undefined : inputs, deployment, problems);
  const installer = options.installer ?? 'platform';
  if (installer === 'access' && deployment?.file.stock_url) {
    problems.add('installer', '--installer', 'Access\'s runner installs Access alone. An installation with Stock is installed by Platform.');
  }
  let config;
  let change;
  // Combined rules only make sense on inputs that are fine one by one.
  if (deployment && !problems.list.length) {
    config = validated({ ...deployment.file, ...(deployment.local ? {} : operator.file) }, deployment.local, !!deployment.file.smtp, problems);
  }
  if (options.previous !== undefined) {
    const earlier = new Problems();
    const previous = readDeployment(readJson(options.previous, 'previous', earlier), earlier);
    for (const p of earlier.list) problems.add(p.code, p.field.startsWith('previous') ? p.field : `previous.${p.field}`, p.message);
    if (previous && config && !earlier.list.length) change = compare(previous, deployment, problems);
  }
  const missing = deployment?.local ? [] : operator.missing;
  const status = problems.list.length || !config ? 'refused' : missing.length ? 'incomplete' : 'ready';
  const report = {
    contract: 'access-onboarding', contractVersion: 1, deploymentVersion: 1, status,
    installation: deployment?.key ?? null,
    problems: problems.list, missing,
    installationFile: null, steps: [],
  };
  if (status === 'refused') return report;

  const settings = desired(config);
  const env = envOf(config);
  // A local stack's address is the provisioner's to say.
  if (deployment.local) delete env.NEXT_PUBLIC_SUPABASE_URL;
  const { secrets, file } = deployment;
  const invited = file.invite_app === 'stock' ? file.stock_url : file.access_url;
  return {
    ...report,
    target: { kind: deployment.local ? 'local' : 'hosted', project: deployment.project, hostedRunner: !deployment.local },
    ...(options.previous === undefined ? {} : { change }),
    auth: {
      siteUrl: settings.site_url, redirectUrls: config.redirect_urls,
      signup: 'closed', emailConfirmation: true, passwordMinLength: settings.password_min_length,
      emailRateLimitPerHour: deployment.local ? null : config.email_rate_limit_per_hour,
      smtp: deployment.local || missing.length ? null
        : { host: config.smtp.host, port: config.smtp.port, user: config.smtp.user, adminEmail: config.smtp.admin_email, senderName: config.smtp.sender_name },
      templates: Object.fromEntries(Object.entries(renderTemplates(config.product_name)).map(([type, t]) =>
        [type, { subject: t.subject, sha256: createHash('sha256').update(t.content).digest('hex') }])),
    },
    cookies: { mode: file.cookie_mode, domain: file.cookie_domain ?? null },
    invitations: { app: file.invite_app, redirectTo: `${invited}/auth/callback` },
    apps: { access: { origin: file.access_url, env }, stock: file.stock_url ? { origin: file.stock_url } : null },
    firstAdministrator: { email: file.first_admin_email, userId: 'from this project\'s Auth, once create-first-user is done' },
    secrets: deployment.local ? [] : [
      { name: 'ACCESS_DB_URL', reference: null, usedBy: 'access-hosted.sh, database commands' },
      { name: 'SUPABASE_ACCESS_TOKEN', reference: null, usedBy: 'access-hosted.sh, auth-apply and auth-check' },
      { name: 'ACCESS_SMTP_PASSWORD', reference: secrets.smtp, usedBy: 'access-hosted.sh, auth-apply' },
      { name: 'NEXT_PUBLIC_SUPABASE_ANON_KEY', reference: secrets.anonKey, usedBy: 'the builds of this installation\'s apps' },
      { name: 'SUPABASE_SERVICE_ROLE_KEY', reference: secrets.serviceRoleKey, usedBy: 'the Access server only' },
    ],
    installationFile: status === 'ready' && !deployment.local
      ? { ...file, smtp: config.smtp, email_rate_limit_per_hour: config.email_rate_limit_per_hour } : null,
    notUsed: deployment.notUsed,
    notVerified: [
      'That the project exists, is empty and is this customer\'s (access-hosted.sh plan and auth-check)',
      'SMTP credentials, the sender domain\'s DNS records and mail delivery (first-sign-in)',
      'DNS and TLS of the app origins',
      'That the first administrator\'s user id and address belong together (first-admin)',
    ],
    steps: steps(deployment, change, installer),
  };
}

function usage(message) {
  process.stderr.write(`onboarding: ${message}\nusage: onboarding.mjs check|convert --deployment <file> [--operator <file>] [--previous <file>] [--installer platform|access] | files\n`);
  process.exitCode = EXIT.refused;
}

function main([command, ...args]) {
  if (command === 'files' && !args.length) return void process.stdout.write(FILES.join('\n') + '\n');
  if (command !== 'check' && command !== 'convert') return usage('unknown command');
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, '');
    if (!['deployment', 'operator', 'previous', 'installer'].includes(name) || args[i + 1] === undefined || name in options) return usage(`unexpected ${args[i]}`);
    options[name] = args[i + 1];
  }
  if (!options.deployment) return usage('--deployment is required');
  if (options.installer !== undefined && !['platform', 'access'].includes(options.installer)) return usage('--installer must be platform or access');
  const report = check(options);
  process.exitCode = EXIT[report.status];
  if (command === 'check') return void process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.installationFile) return void process.stdout.write(JSON.stringify(report.installationFile, null, 2) + '\n');
  for (const p of report.problems) process.stderr.write(`onboarding: ${p.field}: ${p.message}\n`);
  for (const m of report.missing) process.stderr.write(`onboarding: missing ${m.input}: ${m.why}\n`);
  if (report.status === 'ready') {
    process.stderr.write('onboarding: a local target has no installation file: Platform provisions it\n');
    process.exitCode = EXIT.refused;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
