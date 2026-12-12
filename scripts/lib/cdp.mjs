/**
 * Minimal Chrome DevTools Protocol driver (no dependencies: Node 22+ has WebSocket).
 * Launches an installed Chromium browser (Chrome or Edge) with remote debugging,
 * opens a page and exposes `send`, `evaluate`, `click` and event waiting.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const BROWSERS = {
  chrome: [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ],
  edge: [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
};

export function findBrowser(name) {
  return (BROWSERS[name] || []).find((p) => existsSync(p)) || null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(name = 'chrome', { headless = true, width = 1280, height = 800, port = 9300 + Math.floor(Math.random() * 500) } = {}) {
  const exe = findBrowser(name);
  if (!exe) throw new Error(`${name} is not installed`);
  const profile = mkdtempSync(join(tmpdir(), `tunexury-${name}-`));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
  ];
  if (headless) args.push('--headless=new');
  args.push('about:blank');
  const proc = spawn(exe, args, { stdio: 'ignore' });

  let version;
  for (let i = 0; i < 80; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      break;
    } catch {
      await sleep(150);
    }
  }
  if (!version) throw new Error(`${name} did not start`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === 'page');
  const browser = await connect(version.webSocketDebuggerUrl);
  const client = await connect(page.webSocketDebuggerUrl);
  client.browser = browser;
  client.version = version.Browser;
  client.close = async () => {
    try {
      await browser.send('Browser.close');
    } catch {
      /* already closed */
    }
    proc.kill();
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* locked files are cleaned up by the OS later */
    }
  };
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  return client;
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (msg) => {
    const data = JSON.parse(msg.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(`${data.error.message} ${data.error.data || ''}`));
      else resolve(data.result);
    } else if (data.method) {
      (listeners.get(data.method) || []).forEach((fn) => fn(data.params));
    }
  };
  const client = {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const msgId = ++id;
        pending.set(msgId, { resolve, reject });
        ws.send(JSON.stringify({ id: msgId, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    once(method, timeout = 30000) {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeout);
        client.on(method, (p) => {
          clearTimeout(t);
          resolve(p);
        });
      });
    },
    /** Evaluate an async function body in the page; returns its JSON value. */
    async evaluate(fnSource, ...args) {
      const expression = `(${fnSource})(...${JSON.stringify(args)})`;
      const res = await client.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result.value;
    },
    /** Real mouse click at the centre of the element matching `selector`. */
    async click(selector) {
      const box = await client.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      }, selector);
      if (!box || !box.w) throw new Error(`Not clickable: ${selector}`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await client.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
      }
      await sleep(60);
    },
    async key(key, code = key) {
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text: key.length === 1 ? key : undefined });
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
    },
    sleep,
  };
  return client;
}
