#!/usr/bin/env node
// Auth settings of an Access installation, as code.
//
//   auth-config.mjs validate <installation.json>
//       Checks the installation file; prints its normalized form.
//   auth-config.mjs desired <installation.json>
//       The Management API body (PATCH /v1/projects/{ref}/config/auth) that
//       the installation must have, without the SMTP password.
//   auth-config.mjs diff <installation.json> <actual.json>
//       Compares a project's current Auth config with the desired one. Prints
//       the keys that differ (never their values) and exits 1 if any do.
//   auth-config.mjs preflight <installation.json> <actual.json> [replaced site URL]
//       Before the first write: refuses a project whose current Auth config
//       belongs to Rhino or to another address than access_url, unless that
//       address is named as the one being replaced.
//   auth-config.mjs smtp-account <installation.json> <actual.json>
//       Exits 1 unless the project already sends through the same SMTP
//       account, so its stored password may be kept.
//   auth-config.mjs app-url <installation.json> <app> [url]
//       The one address the launcher may open for that app; refuses an app or
//       an address outside the installation. Prints an empty line if the
//       file does not say (Phase 1 files, without a url).
//   auth-config.mjs app-env <installation.json> [access|stock]
//       The non-secret build settings of that app of the installation
//       (NEXT_PUBLIC_CUSTOMER_ID, NEXT_PUBLIC_SITE_URL, ...), as KEY=value
//       lines. Needs customer_id; the keys come from the project's API settings.
//   auth-config.mjs local-toml <product name> <dir>
//       Renders the templates into <dir> (a stack's <workdir>/supabase/templates)
//       and prints the config.toml sections that load them; the Supabase CLI
//       resolves content_path against the workdir.
//
// The templates live in supabase/auth-templates/. Values never come from
// another installation: there are no defaults for URLs.
//
// Phase 2 installation files add customer_id (the NEXT_PUBLIC_CUSTOMER_ID of
// its apps) and, when the customer has Stock, stock_url. With customer_id
// set, the allowlist holds exactly the callbacks of the installation's apps.
// Phase 4 files may also state environment, first_admin_email, cookie_mode,
// cookie_domain, invite_app, branding and supabase_url, so that one file holds
// every setting of the installation; scripts/db/onboarding.mjs writes them from
// a Platform deployment. All are optional: earlier files keep their meaning.
//
// Self-contained on purpose (Node only, no package): Platform runs a copy of
// this file and supabase/auth-templates/ alone.
import { readFileSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE_DIR = join(ROOT, 'supabase', 'auth-templates');
const TEMPLATE_TYPES = ['invite', 'recovery', 'confirmation', 'magic_link', 'email_change'];
// Every Rhino app uses 6; auth-ui's MIN_PASSWORD_LENGTH and
// app/lib/auth/passwordLimits.ts must agree with it.
const PASSWORD_MIN_LENGTH = 6;

/** An invalid installation. `field` is the installation file's key. */
export class ConfigError extends Error {
  constructor(message, field = '') {
    super(message);
    this.name = 'ConfigError';
    this.field = field;
  }
}

function fail(message, field) {
  throw new ConfigError(message, field);
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function renderTemplates(productName) {
  const subjects = JSON.parse(readFileSync(join(TEMPLATE_DIR, 'subjects.json'), 'utf8'));
  return Object.fromEntries(TEMPLATE_TYPES.map((type) => {
    const body = readFileSync(join(TEMPLATE_DIR, `${type}.html`), 'utf8');
    if (!body.includes('{{ .RedirectTo }}?token_hash={{ .TokenHash }}&amp;type=')) {
      fail(`template ${type} must link to {{ .RedirectTo }}?token_hash={{ .TokenHash }}&amp;type=...`);
    }
    if (/\{\{\s*\.(SiteURL|ConfirmationURL)\s*\}\}/.test(body)) fail(`template ${type} must not use SiteURL or ConfirmationURL`);
    return [type, {
      subject: subjects[type].replaceAll('__PRODUCT_NAME__', productName),
      content: body.replaceAll('__PRODUCT_NAME__', escapeHtml(productName)),
    }];
  }));
}

function isLocalRef(ref) {
  return /^local-[ab]$/.test(ref);
}

/** Rhino's own domain and the old Vercel names of its apps. */
export function isRhinoHost(hostname) {
  return /(^|\.)rhinoautoglass\.mx$/i.test(hostname) || /^rhino-[a-z0-9-]*\.vercel\.app$/i.test(hostname);
}

/** A lowercase, fully qualified public DNS name: no IP address, no single label. */
export function isPublicHost(hostname) {
  return hostname.length <= 253 && !/^\d+(\.\d+){3}$/.test(hostname) && !/(^|\.)localhost$/.test(hostname)
    && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(hostname);
}

/** One bare address: no display name, list, space or control character. */
export function isAddress(value) {
  return typeof value === 'string' && value.length <= 254
    && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(value);
}

// Shared cookies are the exception: only a domain dedicated to this customer's
// apps. auth-ui refuses the rest at build time; these are its rules, checked
// before anything is configured (tests/onboarding.test.ts compares the two).
const HOSTING_SUFFIXES = ['vercel.app', 'vercel.dev', 'now.sh', 'netlify.app', 'netlify.com', 'herokuapp.com', 'github.io',
  'gitlab.io', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com', 'appspot.com', 'azurewebsites.net',
  'azurestaticapps.net', 'cloudfront.net', 'amazonaws.com', 'amplifyapp.com', 'onrender.com', 'fly.dev', 'railway.app',
  'supabase.co', 'supabase.in', 'supabase.com', 'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'trycloudflare.com', 'loca.lt',
  'deno.dev', 'glitch.me', 'repl.co', 'replit.app', 'surge.sh', 'csb.app', 'vusercontent.net'];
const SECOND_LEVEL = /^(com|net|org|edu|gob|gov|ac|co)\.[a-z]{2}$/;

function checkCookies(mode, domain, origins, local) {
  if (mode === undefined) {
    if (domain !== undefined) fail('cookie_domain needs cookie_mode shared', 'cookie_domain');
    return;
  }
  if (mode !== 'host-only' && mode !== 'shared') fail('cookie_mode must be host-only or shared', 'cookie_mode');
  if (mode === 'host-only') {
    if (domain !== undefined) fail('cookie_domain is only allowed with cookie_mode shared', 'cookie_domain');
    return;
  }
  if (local) fail('cookie_mode shared needs a hosted installation: local stacks use host-only cookies', 'cookie_mode');
  if (typeof domain !== 'string' || !isPublicHost(domain)) fail('cookie_domain must be a plain domain name such as apps.customer.com', 'cookie_domain');
  if (isRhinoHost(domain)) fail(`cookie_domain is a Rhino address (${domain})`, 'cookie_domain');
  if (HOSTING_SUFFIXES.some((s) => domain === s || domain.endsWith(`.${s}`))) {
    fail('cookie_domain is on a hosting suffix that unrelated sites share', 'cookie_domain');
  }
  const labels = domain.split('.');
  if (labels.length <= (SECOND_LEVEL.test(labels.slice(-2).join('.')) ? 3 : 2)) {
    fail('cookie_domain must be a subdomain dedicated to the apps, not the public domain itself', 'cookie_domain');
  }
  for (const origin of origins) {
    const { hostname } = new URL(origin);
    if (hostname !== domain && !hostname.endsWith(`.${domain}`)) fail(`cookie_domain must contain every app; ${origin} is outside it`, 'cookie_domain');
  }
}

const RHINO_IMAGES = ['/rhino-logo.png', '/parabrisas-medallones-van-camioneta-autobuses.webp'];
/** Access's own rules (app/lib/branding.ts, app/lib/installation.ts), and no Rhino name. */
function checkBranding(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('branding must be an object', 'branding');
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = `branding.${key}`;
    if (!['name', 'organization', 'logo', 'auth_background'].includes(key)) fail(`unknown branding key "${key}"`, field);
    if (typeof value !== 'string' || !value.trim()) fail(`${field} must be text`, field);
    if (key === 'name' || key === 'organization') {
      if (value.length > 60 || /[\r\n<>]/.test(value)) fail(`${field} must be one line of at most 60 characters`, field);
      if (/rhino/i.test(value)) fail(`${field} is Rhino's brand`, field);
    } else {
      let host = '';
      if (!/^\/(?!\/)[^\s?#\\]*$/.test(value)) {
        try {
          const url = new URL(value);
          if (url.protocol === 'https:' && !url.username && !url.password) host = url.hostname;
        } catch { /* refused below */ }
        if (!host) fail(`${field} must be a path under /public or an https URL`, field);
      }
      if (RHINO_IMAGES.includes(value) || isRhinoHost(host)) fail(`${field} is a Rhino image`, field);
    }
    out[key] = value.trim();
  }
  return out;
}

function checkSmtp(s) {
  const fields = ['host', 'port', 'user', 'admin_email', 'sender_name'];
  if (!s || typeof s !== 'object' || Array.isArray(s)) fail('smtp must be an object', 'smtp');
  for (const key of Object.keys(s)) {
    if (key === 'pass' || key === 'password') fail('the SMTP password never goes in the file: set ACCESS_SMTP_PASSWORD', `smtp.${key}`);
    if (!fields.includes(key)) fail(`unknown smtp key "${key}"`, `smtp.${key}`);
  }
  for (const key of fields) if (s[key] === undefined || s[key] === '') fail(`smtp.${key} is required`, `smtp.${key}`);
  if (typeof s.host !== 'string' || !isPublicHost(s.host.toLowerCase())) {
    fail('smtp.host must be the mail server\'s public host name, without a scheme or port', 'smtp.host');
  }
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) fail('smtp.port must be a port number', 'smtp.port');
  if (typeof s.user !== 'string' || !/^[\x21-\x7e]{1,320}$/.test(s.user)) fail('smtp.user must be one word without spaces', 'smtp.user');
  if (!isAddress(s.admin_email)) fail('smtp.admin_email must be one email address, without a name', 'smtp.admin_email');
  // Mail sent as Rhino would look like Rhino's, and fail its domain's checks.
  if (isRhinoHost(s.admin_email.split('@')[1])) fail('smtp.admin_email is a Rhino address: customers send from their own domain', 'smtp.admin_email');
  if (typeof s.sender_name !== 'string' || s.sender_name.length > 60 || !s.sender_name.trim() || /[\p{Cc}<>"]/u.test(s.sender_name)) {
    fail('smtp.sender_name must be one line of 1–60 characters, without quotes or angle brackets', 'smtp.sender_name');
  }
  if (/rhino/i.test(s.sender_name)) fail('smtp.sender_name is Rhino\'s brand', 'smtp.sender_name');
  return { host: s.host, port: s.port, user: s.user, admin_email: s.admin_email, sender_name: s.sender_name };
}

function checkUrl(value, label, { local, origin }) {
  let url;
  try { url = new URL(value); } catch { fail(`${label} is not an absolute URL: ${value}`, label); }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (!(url.protocol === 'https:' || (local && loopback && url.protocol === 'http:'))) fail(`${label} must use https: ${value}`, label);
  if (url.username || url.password || url.search || url.hash || /[?#*]/.test(value)) {
    fail(`${label} must have no credentials, query, fragment or wildcard: ${value}`, label);
  }
  // An installation never inherits Rhino's addresses: a Rhino host in a
  // customer's allowlist would hand that customer's email-link tokens to Rhino.
  if (isRhinoHost(url.hostname)) {
    fail(`${label} points at a Rhino address (${url.hostname}). Customer installations use their own domains.`, label);
  }
  if (!local && !isPublicHost(url.hostname)) fail(`${label} must use a public host name: ${value}`, label);
  if (origin && url.pathname !== '/') fail(`${label} must be an origin, with no path: ${value}`, label);
  return origin ? url.origin : url.href;
}

export function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('installation file must be a JSON object');
  const known = new Set(['project_ref', 'product_name', 'access_url', 'redirect_urls', 'smtp', 'email_rate_limit_per_hour',
    'customer_id', 'stock_url', 'environment', 'first_admin_email', 'cookie_mode', 'cookie_domain', 'invite_app', 'branding',
    'supabase_url']);
  for (const key of Object.keys(raw)) if (!known.has(key)) fail(`unknown key "${key}"`, key);
  const ref = raw.project_ref;
  if (typeof ref !== 'string' || !(/^[a-z]{20}$/.test(ref) || isLocalRef(ref))) {
    fail('project_ref must be a Supabase project ref (20 lowercase letters) or local-a / local-b', 'project_ref');
  }
  const local = isLocalRef(ref);
  const productName = raw.product_name ?? 'Access';
  if (typeof productName !== 'string' || !productName.trim() || productName.length > 60 || /[\r\n]/.test(productName)) {
    fail('product_name must be one line of 1–60 characters', 'product_name');
  }
  if (typeof raw.access_url !== 'string') fail('access_url is required', 'access_url');
  const accessUrl = checkUrl(raw.access_url, 'access_url', { local, origin: true });
  if (!Array.isArray(raw.redirect_urls) || raw.redirect_urls.some((u) => typeof u !== 'string')) {
    fail('redirect_urls must be a list of URLs', 'redirect_urls');
  }
  const redirectUrls = [...new Set(raw.redirect_urls.map((u, i) => checkUrl(u, `redirect_urls[${i}]`, { local, origin: false })))];
  const ownCallback = `${accessUrl}/auth/callback`;
  if (!redirectUrls.includes(ownCallback)) fail(`redirect_urls must include ${ownCallback}`, 'redirect_urls');
  let customerId = null;
  if (raw.customer_id !== undefined) {
    // The rule of auth-ui's AuthDeployment, which builds the cookie names from it.
    if (typeof raw.customer_id !== 'string' || raw.customer_id.length < 3 || raw.customer_id.length > 40
      || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw.customer_id)) {
      fail('customer_id must be a lowercase slug of 3–40 characters starting with a letter', 'customer_id');
    }
    if (raw.customer_id === 'rhino') fail('customer_id rhino is Rhino\'s own installation, which is not configured here', 'customer_id');
    customerId = raw.customer_id;
  }
  let stockUrl = null;
  if (raw.stock_url !== undefined) {
    if (typeof raw.stock_url !== 'string') fail('stock_url must be a URL', 'stock_url');
    stockUrl = checkUrl(raw.stock_url, 'stock_url', { local, origin: true });
    if (stockUrl === accessUrl) fail('stock_url must differ from access_url', 'stock_url');
    if (!redirectUrls.includes(`${stockUrl}/auth/callback`)) fail(`redirect_urls must include ${stockUrl}/auth/callback`, 'redirect_urls');
  }
  if (customerId) {
    // Every allowed redirect is an app of this installation: a link can only
    // ever deliver its token to this customer's Access or Stock.
    const apps = [ownCallback, ...(stockUrl ? [`${stockUrl}/auth/callback`] : [])];
    for (const url of redirectUrls) {
      if (!apps.includes(url)) fail(`redirect_urls may only list this installation's callbacks (${apps.join(', ')}), not ${url}`, 'redirect_urls');
    }
  }
  let smtp = null;
  if (raw.smtp !== undefined) {
    smtp = checkSmtp(raw.smtp);
  } else if (!local) {
    // Supabase's built-in email only reaches the organization's own members.
    fail('smtp is required: without custom SMTP, Supabase sends no invitation to customer addresses', 'smtp');
  }
  const rate = raw.email_rate_limit_per_hour ?? 30;
  if (!Number.isInteger(rate) || rate < 1 || rate > 1000) fail('email_rate_limit_per_hour must be between 1 and 1000', 'email_rate_limit_per_hour');

  const environment = raw.environment ?? null;
  if (environment !== null && (typeof environment !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(environment) || environment.length > 40)) {
    fail('environment must be a lowercase slug such as production', 'environment');
  }
  const firstAdmin = raw.first_admin_email ?? null;
  if (firstAdmin !== null && !isAddress(firstAdmin)) fail('first_admin_email must be one email address', 'first_admin_email');
  checkCookies(raw.cookie_mode, raw.cookie_domain, stockUrl ? [accessUrl, stockUrl] : [accessUrl], local);
  const inviteApp = raw.invite_app ?? null;
  if (inviteApp !== null && inviteApp !== 'access' && !(inviteApp === 'stock' && stockUrl)) {
    fail('invite_app must be access, or stock when the installation has stock_url', 'invite_app');
  }
  const branding = raw.branding === undefined ? null : checkBranding(raw.branding);
  let supabaseUrl = null;
  if (raw.supabase_url !== undefined) {
    if (local || typeof raw.supabase_url !== 'string') fail('supabase_url is the custom domain of a hosted project', 'supabase_url');
    supabaseUrl = checkUrl(raw.supabase_url, 'supabase_url', { local, origin: true });
    const { hostname } = new URL(supabaseUrl);
    if (/\.supabase\.(co|in)$/.test(hostname) && hostname !== `${ref}.supabase.co`) fail('supabase_url belongs to another project', 'supabase_url');
  }
  return { project_ref: ref, product_name: productName.trim(), access_url: accessUrl, redirect_urls: redirectUrls, smtp,
    email_rate_limit_per_hour: rate, customer_id: customerId, stock_url: stockUrl, environment, first_admin_email: firstAdmin,
    cookie_mode: raw.cookie_mode ?? null, cookie_domain: raw.cookie_domain ?? null, invite_app: inviteApp, branding,
    supabase_url: supabaseUrl };
}

export function desired(config) {
  const body = {
    site_url: config.access_url,
    uri_allow_list: config.redirect_urls.join(','),
    disable_signup: true,
    external_email_enabled: true,
    mailer_autoconfirm: false,
    password_min_length: PASSWORD_MIN_LENGTH,
    rate_limit_email_sent: config.email_rate_limit_per_hour,
  };
  if (config.smtp) {
    Object.assign(body, {
      smtp_host: config.smtp.host,
      smtp_port: String(config.smtp.port),
      smtp_user: config.smtp.user,
      smtp_admin_email: config.smtp.admin_email,
      smtp_sender_name: config.smtp.sender_name,
    });
  }
  for (const [type, t] of Object.entries(renderTemplates(config.product_name))) {
    body[`mailer_subjects_${type}`] = t.subject;
    body[`mailer_templates_${type}_content`] = t.content;
  }
  return body;
}

function same(key, want, have) {
  if (key === 'uri_allow_list') {
    const set = (v) => [...new Set(String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean))].sort().join(',');
    return set(want) === set(have);
  }
  if (typeof want === 'string' && key.startsWith('mailer_templates_')) {
    return String(have ?? '').replace(/\r\n/g, '\n').trim() === want.replace(/\r\n/g, '\n').trim();
  }
  if (typeof want === 'number' || typeof want === 'boolean') return String(want) === String(have);
  return want === have;
}

/** Build settings of one app of the installation; never a key or a secret. */
export function appEnv(config, app = 'access') {
  if (!config.customer_id) fail('app-env needs customer_id in the installation file');
  if (app !== 'access' && app !== 'stock') fail('app-env app must be access or stock');
  if (app === 'stock' && !config.stock_url) fail('this installation has no stock_url');
  const local = { 'local-a': 'http://127.0.0.1:57321', 'local-b': 'http://127.0.0.1:57421' }[config.project_ref];
  const brand = app === 'access' ? config.branding ?? {} : {};
  const lines = [
    `NEXT_PUBLIC_CUSTOMER_ID=${config.customer_id}`,
    `NEXT_PUBLIC_SITE_URL=${app === 'stock' ? config.stock_url : config.access_url}`,
    `NEXT_PUBLIC_ACCESS_URL=${config.access_url}`,
    ...(config.stock_url ? [`NEXT_PUBLIC_STOCK_URL=${config.stock_url}`] : []),
    `NEXT_PUBLIC_SUPABASE_URL=${local ?? config.supabase_url ?? `https://${config.project_ref}.supabase.co`}`,
    ...(config.cookie_mode ? [`NEXT_PUBLIC_AUTH_COOKIE_MODE=${config.cookie_mode}`] : []),
    ...(config.cookie_domain ? [`NEXT_PUBLIC_AUTH_COOKIE_DOMAIN=${config.cookie_domain}`] : []),
    // Stock's brand is Stock's own setting; invitations are sent by Access.
    ...(brand.name ? [`NEXT_PUBLIC_BRAND_NAME=${brand.name}`] : []),
    ...(brand.organization ? [`NEXT_PUBLIC_BRAND_ORGANIZATION=${brand.organization}`] : []),
    ...(brand.logo ? [`NEXT_PUBLIC_BRAND_LOGO=${brand.logo}`] : []),
    ...(brand.auth_background ? [`NEXT_PUBLIC_BRAND_AUTH_BACKGROUND=${brand.auth_background}`] : []),
    ...(app === 'access' && config.invite_app === 'stock' ? [`INVITE_APP_URL=${config.stock_url}`] : []),
  ];
  return lines.join('\n') + '\n';
}

/** Refuses a project whose current Auth settings are somebody else's. */
export function preflight(config, actual, replaced) {
  const site = String(actual.site_url ?? '').trim().replace(/\/$/, '');
  const hosts = [site, ...String(actual.uri_allow_list ?? '').split(',')].map((value) => {
    try { return new URL(value.trim().replaceAll('*', 'x')).hostname; } catch { return ''; }
  });
  if (hosts.some(isRhinoHost)) fail(`project ${config.project_ref} already allows a Rhino address. It is not this customer's project.`, 'project_ref');
  // A new project's Site URL is http://localhost:3000.
  if (!site || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(site) || site === config.access_url) return;
  if (replaced && site === replaced.replace(/\/$/, '')) return;
  fail(`project ${config.project_ref} is already set up for ${site}, not ${config.access_url}. `
    + `If this installation moves, repeat its current address: --replace-site-url ${site}`, 'access_url');
}

/** Whether the project already sends through this SMTP account. */
export function sameSmtpAccount(config, actual) {
  return !!config.smtp && actual.smtp_host === config.smtp.host && actual.smtp_user === config.smtp.user;
}

/** The only address the launcher may open for `app` in this installation; '' if the file does not say. */
export function appUrl(config, app, url) {
  if (config.customer_id && app !== 'access' && !(app === 'stock' && config.stock_url)) {
    fail(`${app} is not an app of this installation (access${config.stock_url ? ', stock' : ''})`, 'stock_url');
  }
  const own = app === 'access' ? config.access_url : app === 'stock' ? config.stock_url : null;
  if (!url) return own ?? '';
  // Phase 1 files name no Stock: any origin with an allowed callback is theirs.
  const allowed = own ? [own] : config.redirect_urls.map((u) => new URL(u).origin);
  const match = allowed.find((origin) => url === origin || url === `${origin}/`);
  if (!match) fail(`${url} is not this installation's address for ${app}${own ? ` (${own})` : ''}`, 'stock_url');
  return match;
}

export function diff(config, actual) {
  return Object.entries(desired(config)).filter(([key, want]) => !same(key, want, actual[key])).map(([key]) => key);
}

function readJson(path) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) { fail(`cannot read ${path}: ${e.code}`); }
  // Never the parser's message: it quotes the file.
  try { return JSON.parse(text); } catch { fail(`${path} is not valid JSON`); }
}

function tomlString(s) {
  return JSON.stringify(s);
}

function main([command, a, b, c]) {
  if (command === 'validate') {
    process.stdout.write(JSON.stringify(validate(readJson(a))) + '\n');
  } else if (command === 'desired') {
    process.stdout.write(JSON.stringify(desired(validate(readJson(a)))) + '\n');
  } else if (command === 'diff') {
    const keys = diff(validate(readJson(a)), readJson(b));
    for (const key of keys) process.stdout.write(`differs: ${key}\n`);
    process.exitCode = keys.length ? 1 : 0;
  } else if (command === 'app-env') {
    process.stdout.write(appEnv(validate(readJson(a)), b));
  } else if (command === 'preflight') {
    preflight(validate(readJson(a)), readJson(b), c);
  } else if (command === 'smtp-account') {
    process.exitCode = sameSmtpAccount(validate(readJson(a)), readJson(b)) ? 0 : 1;
  } else if (command === 'app-url') {
    process.stdout.write(appUrl(validate(readJson(a)), b, c) + '\n');
  } else if (command === 'local-toml') {
    if (!a || !b) fail('local-toml needs a product name and a directory');
    mkdirSync(b, { recursive: true });
    const out = [];
    for (const [type, t] of Object.entries(renderTemplates(a))) {
      writeFileSync(join(b, `${type}.html`), t.content);
      out.push(`[auth.email.template.${type}]`, `subject = ${tomlString(t.subject)}`,
        `content_path = ${tomlString(`./supabase/templates/${type}.html`)}`, '');
    }
    process.stdout.write(out.join('\n'));
  } else {
    fail('usage: auth-config.mjs validate|desired|diff|preflight|smtp-account|app-url|app-env|local-toml ...');
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`auth-config: ${error.message}\n`);
    process.exitCode = 2;
  }
}
