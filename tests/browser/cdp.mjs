// A minimal Chrome DevTools Protocol driver for the browser smoke suite: no
// dependency beyond Node's WebSocket and an installed Chrome. Each context is
// a separate cookie jar (Target.createBrowserContext), like a fresh profile.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_PATHS = [
  process.env.SMOKE_CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean);

export async function launch() {
  const chrome = CHROME_PATHS.find((p) => existsSync(p));
  if (!chrome) throw new Error('No Chrome found: set SMOKE_CHROME to its executable');
  const profile = mkdtempSync(join(tmpdir(), 'access-smoke-chrome-'));
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-sync', '--metrics-recording-only', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
    proc.stderr.on('data', (d) => {
      buffer += d;
      const m = buffer.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', () => reject(new Error('Chrome exited')));
  });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  const browser = new Browser(new WebSocket(endpoint), async () => {
    // Chrome writes to its profile until it exits, so wait before deleting it.
    const force = setTimeout(() => proc.kill('SIGKILL'), 5000);
    proc.kill('SIGTERM');
    await exited;
    clearTimeout(force);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await browser.ready;
  return browser;
}

class Browser {
  constructor(ws, cleanup) {
    this.ws = ws; this.cleanup = cleanup; this.id = 0; this.pending = new Map(); this.listeners = new Set();
    this.ready = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`)); else resolve(msg.result);
      } else if (msg.method) {
        for (const listener of this.listeners) listener(msg);
      }
    };
    // Fail what is still waiting when Chrome drops the socket, so no caller
    // waits for an answer that cannot come.
    ws.onclose = () => {
      for (const { reject } of this.pending.values()) reject(new Error('Chrome closed the connection'));
      this.pending.clear();
    };
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  /** A new isolated context (own cookies and storage) with one page. */
  async context() {
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, sessionId, browserContextId);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    return page;
  }

  async close() {
    // Best effort and bounded: Chrome may not answer while it shuts down.
    let timer;
    const bound = new Promise((resolve) => { timer = setTimeout(resolve, 3000); });
    await Promise.race([this.send('Browser.close').catch(() => {}), bound]);
    clearTimeout(timer);
    this.ws.close();
    await this.cleanup();
  }
}

class Page {
  constructor(browser, sessionId, contextId) { this.browser = browser; this.sessionId = sessionId; this.contextId = contextId; }
  send(method, params) { return this.browser.send(method, params, this.sessionId); }

  async goto(url) {
    const { errorText } = await this.send('Page.navigate', { url });
    if (errorText) throw new Error(`navigation to ${url} failed: ${errorText}`);
    await this.settle();
  }

  /**
   * Runs `fn`, a function written in this suite, inside the page under test
   * (Runtime.evaluate) and returns its JSON value. Only the suite's own code
   * runs here; arguments are passed as JSON, never spliced in as source.
   */
  async evaluate(fn, ...args) {
    const expression = typeof fn === 'function' ? `(${fn})(...${JSON.stringify(args)})` : fn;
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async settle() {
    await this.waitFor(() => document.readyState === 'complete', 'page load');
  }

  async waitFor(predicate, what, timeout = 15000, ...args) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try { if ((last = await this.evaluate(predicate, ...args))) return last; } catch { /* navigating */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`timed out waiting for ${what} (at ${await this.url().catch(() => '?')})`);
  }

  url() { return this.evaluate(() => location.href); }

  async waitForUrl(test, what) {
    return this.waitFor((source) => new RegExp(source).test(location.href) && document.readyState === 'complete', what, 20000, test.source);
  }

  /** Types into the input with this id, as a user would (React sees real input events). */
  async type(id, text) {
    await this.waitFor((i) => !!document.getElementById(i), `#${id}`, 15000, id);
    await this.evaluate((i) => { const el = document.getElementById(i); el.focus(); el.select?.(); }, id);
    await this.send('Input.insertText', { text });
  }

  /** Clicks the visible button or link whose text is exactly `label`. */
  async click(label) {
    await this.waitFor((l) => [...document.querySelectorAll('button, a')].some((el) => el.textContent.trim() === l && !el.disabled),
      `"${label}"`, 15000, label);
    await this.evaluate((l) => [...document.querySelectorAll('button, a')].find((el) => el.textContent.trim() === l && !el.disabled).click(), label);
  }

  text() { return this.evaluate(() => document.body.innerText); }

  /** Cookies this context holds for `url`. */
  async cookies(url) {
    const { cookies } = await this.browser.send('Storage.getCookies', { browserContextId: this.contextId });
    const host = new URL(url).hostname;
    return cookies.filter((c) => c.domain === host || c.domain === '.' + host);
  }
}
