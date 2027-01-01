// Test harness for Cal PWA E2E suite.
// Starts the real createApp() server on an ephemeral port with ALLOW_DEV_AUTH=1,
// temp SQLite database, and injectable mocked offFetch, plus a headless Chrome
// DevTools Protocol client built strictly on Node's built-in WebSocket.
// Zero npm dependencies.

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const CHROME_PATH_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

export function findChrome() {
  const fromEnv = process.env.CHROME_PATH || process.env.CHROME_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const fixed = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (fixed) return fixed;
  const dirs = (process.env.PATH || '').split(':').filter(Boolean);
  for (const dir of dirs) {
    for (const name of CHROME_PATH_NAMES) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Start Cal's real HTTP server via server/http.js createApp() on an ephemeral port.
 * Uses temp SQLite and ALLOW_DEV_AUTH=1 with zero external network calls.
 */
export async function startCalServer({ offFetch, devUserEmail = 'e2e@example.test' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cal-e2e-db-'));
  const dbPath = join(dir, 'cal.sqlite');
  const { createApp } = await import('../../server/http.js');

  const app = createApp({
    dbPath,
    allowDevAuth: true,
    devUserEmail,
    offFetch: offFetch || (async () => new Response(JSON.stringify({ status: 0 }), { status: 404 })),
    // Also support env-style options if backend reads process.env or nested config
    config: {
      DB_PATH: dbPath,
      ALLOW_DEV_AUTH: '1',
      DEV_USER_EMAIL: devUserEmail,
    },
  });

  const server = app.server || app;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/`;

  return {
    url,
    port: addr.port,
    dbPath,
    async close() {
      await new Promise((done) => {
        try {
          if (typeof app.close === 'function') {
            Promise.resolve(app.close()).finally(done);
          } else {
            server.close(done);
          }
        } catch {
          done();
        }
      });
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/** Launch headless Chrome and attach to its first page target. */
export async function launchChrome(binary, { width = 412, height = 915 } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'cal-chrome-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-background-networking',
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${width},${height}`,
    'about:blank',
  ];
  if (process.platform === 'linux') {
    args.unshift('--no-sandbox', '--disable-dev-shm-usage');
  }
  const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not report a debug port')), 20000);
    child.stderr.on('data', (d) => {
      buf += d.toString();
      const m = /ws:\/\/[^\s]+/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code})`));
    });
  });

  const browser = await connect(wsUrl);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const targets = await fetch(new URL('/json/list', wsUrl.replace('ws://', 'http://')).href).then(
    (r) => r.json()
  );
  const page = targets.find((t) => t.id === targetId);
  const session = await connect(page.webSocketDebuggerUrl);
  await session.send('Page.enable');
  await session.send('Runtime.enable');

  return {
    session,
    async captureScreenshot(outPath) {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(outPath, Buffer.from(data, 'base64'));
      return outPath;
    },
    async close() {
      try {
        session.close();
        browser.close();
      } catch {
        /* ignore */
      }
      child.kill('SIGKILL');
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    const listeners = [];
    let id = 0;

    ws.addEventListener('open', () =>
      resolve({
        send(method, params = {}) {
          id += 1;
          const msgId = id;
          return new Promise((ok, fail) => {
            pending.set(msgId, { ok, fail });
            ws.send(JSON.stringify({ id: msgId, method, params }));
          });
        },
        on(fn) {
          listeners.push(fn);
        },
        close: () => ws.close(),
      })
    );
    ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)));
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { ok, fail } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) fail(new Error(msg.error.message));
        else ok(msg.result);
      } else {
        listeners.forEach((fn) => fn(msg));
      }
    });
  });
}

/** Evaluate an expression in the page and return its JSON value. */
export async function evaluate(session, expression) {
  const result = await session.send('Runtime.evaluate', {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        'page exception'
    );
  }
  return result.result.value;
}

/** Poll `expression` until it is truthy. */
export async function waitFor(session, expression, { timeout = 8000, label = expression } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await evaluate(session, `return !!(${expression});`)) return true;
    if (Date.now() > deadline) throw new Error(`timeout waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 60));
  }
}

/** Set value on an input/textarea and dispatch React/Preact-friendly input event. */
export async function setInputValue(session, selector, value) {
  const ok = await evaluate(
    session,
    `const el = document.querySelector(${JSON.stringify(selector)});
     if (!el) return false;
     el.focus();
     const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
     const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
     if (setter) setter.call(el, ${JSON.stringify(value)});
     else el.value = ${JSON.stringify(value)};
     el.dispatchEvent(new Event('input', { bubbles: true }));
     el.dispatchEvent(new Event('change', { bubbles: true }));
     return true;`
  );
  if (!ok) throw new Error(`input not found: ${selector}`);
}

/** Click first element matching selector. */
export async function click(session, selector) {
  const ok = await evaluate(
    session,
    `const el = document.querySelector(${JSON.stringify(selector)});
     if (!el) return false;
     el.click();
     return true;`
  );
  if (!ok) throw new Error(`element not found: ${selector}`);
}

/** Click first element matching selector whose text includes `text`. */
export async function clickText(session, selector, text) {
  const clicked = await evaluate(
    session,
    `const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
       .find(e => e.textContent.trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())}));
     if (!el) return false;
     el.click();
     return true;`
  );
  if (!clicked) throw new Error(`no ${selector} matching "${text}"`);
  return clicked;
}
