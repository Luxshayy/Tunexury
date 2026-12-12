/**
 * Focused A/V sync measurement. Records the kick track (test-media/kicks.wav, made by
 * scripts/make-kicks.mjs) through the real UI with nothing changing during the take, then
 * measures, in a separate browser instance, the lag between kicks in the exported audio and
 * brightness jumps in the exported video, over a ±1.5 s window.
 *   node scripts/sync-test.mjs [--browser chrome|edge] [--format mp4|webm] [--vis particles]
 */
import { createServer } from 'node:http';
import { mkdirSync, readdirSync, statSync, createReadStream, existsSync } from 'node:fs';
import { join, resolve, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';
import { inspect } from './lib/container.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => (process.argv.indexOf(`--${n}`) > 0 ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const browser = arg('browser', 'chrome');
const format = arg('format', 'mp4');
const vis = arg('vis', 'particles');
const audio = join(root, 'test-media', 'kicks.wav');
if (!existsSync(audio)) throw new Error('Run node scripts/make-kicks.mjs first');
const out = join(root, 'test-results', `sync-${Date.now()}-${browser}-${format}-${vis}`);
mkdirSync(out, { recursive: true });

const c = await launch(browser, { width: 1440, height: 900 });
await c.browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out, eventsEnabled: true });
await c.send('Page.navigate', { url: arg('url', 'http://localhost:4173/') });
await c.once('Page.loadEventFired');
await c.sleep(1500);
const { root: doc } = await c.send('DOM.getDocument');
const { nodeId } = await c.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#file-input' });
await c.send('DOM.setFileInputFiles', { nodeId, files: [audio] });
await c.sleep(1500);
await c.click(`.vis-item[data-vis="${vis}"]`);
await c.click('[data-ref="play"]');
await c.sleep(2500);
await c.click('#btn-capture');
await c.click('[data-cap="resolution"] [data-value="720"]');
if (await c.evaluate(() => !!document.querySelector('[data-cap="format"]'))) await c.click(`[data-cap="format"] [data-value="${format}"]`);
const from = await c.evaluate(() => document.getElementById('tunexury-audio').currentTime);
await c.click('#capture-panel [data-act="start"]');
await c.sleep(12000);
await c.click('#rec-hud [data-act="stop"]');
await c.evaluate(() => new Promise((r) => { const t = setInterval(() => document.getElementById('capture-result').open && (clearInterval(t), r()), 100); }));
const begin = c.browser.once('Browser.downloadWillBegin');
await c.click('#capture-result [data-ref="download"]');
const { suggestedFilename } = await begin;
for (let i = 0; i < 100 && !readdirSync(out).includes(suggestedFilename); i++) await c.sleep(100);
await c.sleep(500);
await c.close();

const file = join(out, suggestedFilename);
const container = inspect(file);
const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url);
  const path = url === '/verify.html' ? join(root, 'scripts', 'verify', 'verify.html') : url.startsWith('/out/') ? file : url.startsWith('/media/') ? audio : null;
  if (!path) return res.writeHead(404).end();
  const total = statSync(path).size;
  const type = { '.html': 'text/html', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav' }[extname(path)];
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const s = m[1] ? +m[1] : 0, e = m[2] ? Math.min(+m[2], total - 1) : total - 1;
    res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${s}-${e}/${total}`, 'Content-Length': e - s + 1 });
    return createReadStream(path, { start: s, end: e }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': total });
  createReadStream(path).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const v = await launch(browser);
await v.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/verify.html` });
await v.once('Page.loadEventFired');
const report = await v.evaluate((a) => window.verify(a), { file: `/out/${encodeURIComponent(basename(file))}`, source: '/media/kicks.wav', sourceStart: from, maxLagMs: 1500 });
await v.close();
server.close();
console.log(JSON.stringify({ browser, format, vis, file: basename(file), recordFrom: +from.toFixed(3), tracks: container.tracks.map((t) => ({ type: t.type, start: t.start, duration: +t.duration.toFixed(3) })), sourceMatch: report.sourceMatch, sync: report.sync, frames: { fps: report.frames.effectiveFps, luma: report.frames.lumaRange } }));
process.exit(0);
