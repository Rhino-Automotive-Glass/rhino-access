// Browser smoke suite for one served Access installation, optionally next to
// a second one (the peer). Run it through scripts/test/local-app.mjs, which
// checks the target, builds and serves the app and passes these settings;
// Phase 2D can run it the same way against any loopback origins.
//
//   SMOKE_ACCESS_URL       this Access, http://localhost:<port>
//   SMOKE_CUSTOMER         its NEXT_PUBLIC_CUSTOMER_ID
//   SMOKE_MAIL_URL         its project's mail catcher (Mailpit)
//   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   a synthetic administrator
//   SMOKE_PRODUCT_NAME     expected product name (default "Access")
//   SMOKE_STOCK_URL        its Stock origin, when the installation has Stock
//   SMOKE_EXPECT_STOCK_CARD=1  Stock is registered, active and on that origin
//   SMOKE_PEER_FILE        JSON of another served installation (same keys,
//                          lower camel case), for the two-installation checks
//
// Every account it creates is synthetic (smoke-<run>-…@example.test), made
// through Access's own invitation, with random passwords kept in memory.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from './cdp.mjs';

const loopback = (value, label) => {
  assert.match(value ?? '', /^http:\/\/localhost:\d+$/, `${label} must be http://localhost:<port>`);
  return value;
};
const self = {
  access: loopback(process.env.SMOKE_ACCESS_URL, 'SMOKE_ACCESS_URL'),
  customer: process.env.SMOKE_CUSTOMER,
  mail: process.env.SMOKE_MAIL_URL,
  adminEmail: process.env.SMOKE_ADMIN_EMAIL,
  adminPassword: process.env.SMOKE_ADMIN_PASSWORD,
  productName: process.env.SMOKE_PRODUCT_NAME || 'Access',
  stock: process.env.SMOKE_STOCK_URL || null,
  expectStockCard: process.env.SMOKE_EXPECT_STOCK_CARD === '1',
};
for (const key of ['customer', 'mail', 'adminEmail', 'adminPassword']) assert.ok(self[key], `missing SMOKE setting for ${key}`);
assert.match(self.mail, /^http:\/\/127\.0\.0\.1:\d+$/, 'SMOKE_MAIL_URL must be a loopback mail catcher');
const peer = process.env.SMOKE_PEER_FILE ? JSON.parse(readFileSync(process.env.SMOKE_PEER_FILE, 'utf8')) : null;
if (peer) {
  loopback(peer.access, 'peer access');
  assert.notEqual(peer.access, self.access);
}

const run = randomBytes(3).toString('hex');
const email = (label) => `smoke-${run}-${label}@example.test`;
const password = () => randomBytes(15).toString('base64');
const sessionCookie = (customer) => new RegExp(`^sb-${customer}-[0-9a-f]{8}-auth-token(\\.\\d+)?$`);
let browser;

before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

/** The newest email to `to` since `since` whose link has this `type` (invite, recovery, …). */
async function mailTo(mail, to, since, type) {
  for (let i = 0; i < 60; i++) {
    const list = await (await fetch(`${mail}/api/v1/search?query=${encodeURIComponent('to:' + to)}`)).json();
    for (const found of (list.messages ?? []).filter((m) => Date.parse(m.Created) >= since)) {
      const message = await (await fetch(`${mail}/api/v1/message/${found.ID}`)).json();
      const href = String(message.HTML).match(/href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
      assert.ok(href, 'the email has a link');
      const link = new URL(href);
      if (link.searchParams.get('type') === type) return { subject: message.Subject, link, html: String(message.HTML) };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no ${type} email for ${to}`);
}

async function signIn(page, origin, address, secret) {
  await page.goto(origin + '/login');
  await page.type('login-email', address);
  await page.type('login-password', secret);
  await page.click('Iniciar sesión');
  await page.waitForUrl(new RegExp(`^${origin}/$`), 'the launcher after sign-in');
}

/** Same-origin JSON request from the page, with its cookies. */
function api(page, path, init) {
  return page.evaluate(async (p, i) => {
    const r = await fetch(p, i && { ...i, headers: { 'content-type': 'application/json' } });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, path, init ?? null);
}

/** The administrator of `inst` invites `address` with `role`; the invitee sets a password. */
async function invited(inst, address, role) {
  const admin = await browser.context();
  await signIn(admin, inst.access, inst.adminEmail, inst.adminPassword);
  const roles = await api(admin, '/api/admin/roles');
  const roleId = roles.body?.data?.find((r) => r.name === role)?.id ?? roles.body?.find?.((r) => r.name === role)?.id;
  assert.ok(roleId, `role ${role} on ${inst.access}`);
  const since = Date.now() - 1000;
  const sent = await api(admin, '/api/admin/users/invite', { method: 'POST', body: JSON.stringify({ email: address, role_id: roleId }) });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const mail = await mailTo(inst.mail, address, since, 'invite');
  assert.equal(mail.link.origin + mail.link.pathname, `${inst.access}/auth/callback`);
  assert.equal(mail.link.searchParams.get('type'), 'invite');
  return mail;
}

/** Signs out through the header's account menu, as a user would. */
async function signOut(page, origin) {
  await page.waitFor(() => !!document.querySelector('[aria-label="Account menu"]'), 'account menu');
  await page.evaluate(() => document.querySelector('[aria-label="Account menu"]').click());
  await page.click('Sign Out');
  await page.waitForUrl(new RegExp(`^${origin}/login`), '/login after sign-out');
}

async function choosePassword(page, secret) {
  await page.waitForUrl(/\/reset-password$/, '/reset-password');
  await page.type('new-password', secret);
  await page.type('confirm-new-password', secret);
  await page.click('Actualizar contraseña');
}

const state = {};

test('serves only its own host', async () => {
  const port = new URL(self.access).port;
  const wrong = await fetch(`http://127.0.0.1:${port}/login`, { redirect: 'manual' });
  assert.equal(wrong.status, 400);
  assert.equal(await wrong.text(), 'Esta dirección no corresponde a esta aplicación.');
  const ok = await fetch(`${self.access}/login`, { redirect: 'manual' });
  assert.equal(ok.status, 200);
});

test('signed out: the login page, with this installation\'s branding only', async () => {
  const page = await browser.context();
  await page.goto(self.access + '/');
  await page.waitForUrl(new RegExp(`^${self.access}/login$`), 'redirect to /login');
  const title = await page.evaluate(() => document.title);
  assert.ok(title.includes(self.productName), `title "${title}"`);
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  if (self.customer !== 'rhino') {
    assert.doesNotMatch(html, /rhino|parabrisas/i, 'a customer page shows Rhino assets or names');
  }
  const icon = await page.evaluate(() => document.querySelector('link[rel~="icon"]')?.getAttribute('href'));
  assert.ok(icon, 'the page has an icon');
  assert.match(await page.text(), /Iniciar sesión/);
});

test('administrator sign-in: host-only cookies named for this installation', async () => {
  const page = await browser.context();
  await signIn(page, self.access, self.adminEmail, self.adminPassword);
  const cookies = await page.cookies(self.access);
  const auth = cookies.filter((c) => c.name.startsWith('sb-'));
  assert.ok(auth.length > 0, 'no session cookie');
  for (const c of auth) {
    assert.match(c.name, sessionCookie(self.customer));
    assert.equal(c.domain, 'localhost', `${c.name} is not host-only`);
  }
  state.admin = page;
});

test('invitation: a real first password, then the launcher for this installation only', async () => {
  const address = email('viewer');
  const mail = await invited(self, address, 'viewer');
  if (self.customer !== 'rhino') assert.doesNotMatch(mail.html, /rhinoautoglass|vercel\.app/);
  const page = await browser.context();
  await page.goto(mail.link.href);
  const secret = password();
  await choosePassword(page, secret);
  await page.waitForUrl(new RegExp(`^${self.access}/$`), 'the launcher after choosing a password');
  // The launcher has loaded once it shows cards or says there are none.
  const links = await page.waitFor(() => document.getElementById('apps-heading')
    && (document.querySelector('.app-card') || document.body.innerText.includes('No apps assigned yet'))
    && [...document.querySelectorAll('a[target="_blank"]')].map((a) => a.href), 'the launcher');
  if (self.expectStockCard) {
    assert.ok(links.some((href) => href.startsWith(self.stock + '/')), `no Stock card: ${links.join(', ')}`);
  }
  const allowed = [self.access, ...(self.stock ? [self.stock] : [])];
  for (const href of links) assert.ok(allowed.includes(new URL(href).origin), `foreign link ${href}`);
  if (!self.stock) assert.equal(links.length, 0);
  state.viewer = { address, secret };
});

test('recovery in the browser: request, mail, new password, sign-out, sign-in', async () => {
  const page = await browser.context();
  await page.goto(self.access + '/forgot-password');
  const since = Date.now() - 1000;
  await page.type('forgot-email', state.viewer.address);
  await page.click('Enviar enlace');
  const mail = await mailTo(self.mail, state.viewer.address, since, 'recovery');
  assert.equal(mail.link.origin + mail.link.pathname, `${self.access}/auth/callback`);
  assert.equal(mail.link.searchParams.get('type'), 'recovery');
  state.recoveryLink = mail.link;
  if (peer) {
    // Opened on the other installation's Access: its Auth does not know the
    // token, so it signs nobody in, and the token stays usable here.
    const other = new URL(mail.link); other.host = new URL(peer.access).host;
    const refused = await fetch(other, { redirect: 'manual' });
    assert.equal(refused.status, 307);
    assert.equal(refused.headers.get('location'), `${peer.access}/login?error=link_invalid`);
    assert.doesNotMatch(refused.headers.get('set-cookie') ?? '', /auth-token=[^;]/);
  }
  await page.goto(mail.link.href);
  const secret = password();
  await choosePassword(page, secret);
  await page.waitForUrl(new RegExp(`^${self.access}/$`), 'the launcher after recovery');
  state.viewer.secret = secret;

  await signOut(page, self.access);
  const left = (await page.cookies(self.access)).filter((c) => sessionCookie(self.customer).test(c.name));
  assert.deepEqual(left.map((c) => c.name), [], 'session cookie left after sign-out');
  await signIn(page, self.access, state.viewer.address, secret);
  const used = await fetch(mail.link, { redirect: 'manual' });
  assert.match(used.headers.get('location') ?? '', /\/login\?error=link_invalid$/);
});

test('two installations in one browser: the same address, separate sessions and roles', { skip: !peer && 'no peer' }, async () => {
  const address = email('shared');
  const secrets = {};
  for (const [inst, role] of [[self, 'viewer'], [{ ...peer, access: peer.access }, 'editor']]) {
    const mail = await invited(inst, address, role);
    const page = await browser.context();
    await page.goto(mail.link.href);
    secrets[inst.access] = password();
    await choosePassword(page, secrets[inst.access]);
    await page.waitForUrl(new RegExp(`^${inst.access}/$`), 'launcher');
  }
  // One cookie jar for both: cookies for localhost reach every port.
  const page = await browser.context();
  await signIn(page, self.access, address, secrets[self.access]);
  await signIn(page, peer.access, address, secrets[peer.access]);
  const names = (await page.cookies(self.access)).map((c) => c.name).filter((n) => n.startsWith('sb-'));
  assert.ok(names.some((n) => sessionCookie(self.customer).test(n)) && names.some((n) => sessionCookie(peer.customer).test(n)), names.join());
  const roleAt = async (origin) => {
    await page.goto(origin + '/account/password');
    return (await api(page, '/api/me/permissions')).body?.role?.name ?? null;
  };
  assert.equal(await roleAt(self.access), 'viewer');
  assert.equal(await roleAt(peer.access), 'editor');
  // Signing out of this one leaves the other signed in.
  await page.goto(self.access + '/');
  await signOut(page, self.access);
  assert.equal(await roleAt(peer.access), 'editor');
  await page.goto(self.access + '/account/password');
  await page.waitForUrl(new RegExp(`^${self.access}/login`), 'still signed out here');
});
