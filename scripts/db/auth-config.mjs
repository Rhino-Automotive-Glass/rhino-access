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
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE_DIR = join(ROOT, 'supabase', 'auth-templates');
const TEMPLATE_TYPES = ['invite', 'recovery', 'confirmation', 'magic_link', 'email_change'];
// Every Rhino app uses 6; auth-ui's MIN_PASSWORD_LENGTH and
// app/lib/auth/passwordLimits.ts must agree with it.
const PASSWORD_MIN_LENGTH = 6;

function fail(message) {
  process.stderr.write(`auth-config: ${message}\n`);
  process.exit(2);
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

function checkUrl(value, label, { local, origin }) {
  let url;
  try { url = new URL(value); } catch { fail(`${label} is not an absolute URL: ${value}`); }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (!(url.protocol === 'https:' || (local && loopback && url.protocol === 'http:'))) fail(`${label} must use https: ${value}`);
  if (url.username || url.password || url.search || url.hash || /[?#*]/.test(value)) {
    fail(`${label} must have no credentials, query, fragment or wildcard: ${value}`);
  }
  // An installation never inherits Rhino's addresses: a Rhino host in a
  // customer's allowlist would hand that customer's email-link tokens to Rhino.
  if (/(^|\.)rhinoautoglass\.mx$/.test(url.hostname) || /^rhino-[a-z0-9-]*\.vercel\.app$/.test(url.hostname)) {
    fail(`${label} points at a Rhino address (${url.hostname}). Customer installations use their own domains.`);
  }
  if (origin && url.pathname !== '/') fail(`${label} must be an origin, with no path: ${value}`);
  return origin ? url.origin : url.href;
}

export function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('installation file must be a JSON object');
  const known = new Set(['project_ref', 'product_name', 'access_url', 'redirect_urls', 'smtp', 'email_rate_limit_per_hour',
    'customer_id', 'stock_url']);
  for (const key of Object.keys(raw)) if (!known.has(key)) fail(`unknown key "${key}"`);
  const ref = raw.project_ref;
  if (typeof ref !== 'string' || !(/^[a-z]{20}$/.test(ref) || isLocalRef(ref))) {
    fail('project_ref must be a Supabase project ref (20 lowercase letters) or local-a / local-b');
  }
  const local = isLocalRef(ref);
  const productName = raw.product_name ?? 'Access';
  if (typeof productName !== 'string' || !productName.trim() || productName.length > 60 || /[\r\n]/.test(productName)) {
    fail('product_name must be one line of 1–60 characters');
  }
  if (typeof raw.access_url !== 'string') fail('access_url is required');
  const accessUrl = checkUrl(raw.access_url, 'access_url', { local, origin: true });
  if (!Array.isArray(raw.redirect_urls) || raw.redirect_urls.some((u) => typeof u !== 'string')) {
    fail('redirect_urls must be a list of URLs');
  }
  const redirectUrls = [...new Set(raw.redirect_urls.map((u, i) => checkUrl(u, `redirect_urls[${i}]`, { local, origin: false })))];
  const ownCallback = `${accessUrl}/auth/callback`;
  if (!redirectUrls.includes(ownCallback)) fail(`redirect_urls must include ${ownCallback}`);
  let customerId = null;
  if (raw.customer_id !== undefined) {
    // The rule of auth-ui's AuthDeployment, which builds the cookie names from it.
    if (typeof raw.customer_id !== 'string' || raw.customer_id.length < 3 || raw.customer_id.length > 40
      || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw.customer_id)) {
      fail('customer_id must be a lowercase slug of 3–40 characters starting with a letter');
    }
    if (raw.customer_id === 'rhino') fail('customer_id rhino is Rhino\'s own installation, which is not configured here');
    customerId = raw.customer_id;
  }
  let stockUrl = null;
  if (raw.stock_url !== undefined) {
    if (typeof raw.stock_url !== 'string') fail('stock_url must be a URL');
    stockUrl = checkUrl(raw.stock_url, 'stock_url', { local, origin: true });
    if (stockUrl === accessUrl) fail('stock_url must differ from access_url');
    if (!redirectUrls.includes(`${stockUrl}/auth/callback`)) fail(`redirect_urls must include ${stockUrl}/auth/callback`);
  }
  if (customerId) {
    // Every allowed redirect is an app of this installation: a link can only
    // ever deliver its token to this customer's Access or Stock.
    const apps = [ownCallback, ...(stockUrl ? [`${stockUrl}/auth/callback`] : [])];
    for (const url of redirectUrls) {
      if (!apps.includes(url)) fail(`redirect_urls may only list this installation's callbacks (${apps.join(', ')}), not ${url}`);
    }
  }
  let smtp = null;
  if (raw.smtp !== undefined) {
    const s = raw.smtp;
    const fields = ['host', 'port', 'user', 'admin_email', 'sender_name'];
    if (!s || typeof s !== 'object') fail('smtp must be an object');
    for (const key of Object.keys(s)) {
      if (key === 'pass' || key === 'password') fail('the SMTP password never goes in the file: set ACCESS_SMTP_PASSWORD');
      if (!fields.includes(key)) fail(`unknown smtp key "${key}"`);
    }
    for (const key of fields) if (s[key] === undefined || s[key] === '') fail(`smtp.${key} is required`);
    if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) fail('smtp.port must be a port number');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.admin_email)) fail('smtp.admin_email must be an email address');
    smtp = { host: String(s.host), port: s.port, user: String(s.user), admin_email: s.admin_email, sender_name: String(s.sender_name) };
  } else if (!local) {
    // Supabase's built-in email only reaches the organization's own members.
    fail('smtp is required: without custom SMTP, Supabase sends no invitation to customer addresses');
  }
  const rate = raw.email_rate_limit_per_hour ?? 30;
  if (!Number.isInteger(rate) || rate < 1 || rate > 1000) fail('email_rate_limit_per_hour must be between 1 and 1000');
  return { project_ref: ref, product_name: productName.trim(), access_url: accessUrl, redirect_urls: redirectUrls, smtp,
    email_rate_limit_per_hour: rate, customer_id: customerId, stock_url: stockUrl };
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
  const lines = [
    `NEXT_PUBLIC_CUSTOMER_ID=${config.customer_id}`,
    `NEXT_PUBLIC_SITE_URL=${app === 'stock' ? config.stock_url : config.access_url}`,
    `NEXT_PUBLIC_ACCESS_URL=${config.access_url}`,
    ...(config.stock_url ? [`NEXT_PUBLIC_STOCK_URL=${config.stock_url}`] : []),
    `NEXT_PUBLIC_SUPABASE_URL=${local ?? `https://${config.project_ref}.supabase.co`}`,
  ];
  return lines.join('\n') + '\n';
}

export function diff(config, actual) {
  return Object.entries(desired(config)).filter(([key, want]) => !same(key, want, actual[key])).map(([key]) => key);
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (e) { fail(`cannot read ${path}: ${e.message}`); }
}

function tomlString(s) {
  return JSON.stringify(s);
}

function main([command, a, b]) {
  if (command === 'validate') {
    process.stdout.write(JSON.stringify(validate(readJson(a))) + '\n');
  } else if (command === 'desired') {
    process.stdout.write(JSON.stringify(desired(validate(readJson(a)))) + '\n');
  } else if (command === 'diff') {
    const keys = diff(validate(readJson(a)), readJson(b));
    for (const key of keys) process.stdout.write(`differs: ${key}\n`);
    process.exit(keys.length ? 1 : 0);
  } else if (command === 'app-env') {
    process.stdout.write(appEnv(validate(readJson(a)), b));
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
    fail('usage: auth-config.mjs validate|desired|diff|app-env|local-toml ...');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
