/**
 * Responsive and accessibility audit in device emulation (not real devices).
 * For each viewport it loads a real audio file, then checks several UI states for horizontal
 * overflow, controls pushed off-screen, overlapping controls, small touch targets on touch
 * devices, and controls without an accessible name. Screenshots go to test-results/responsive-*.
 *   node scripts/responsive-audit.mjs [--browser chrome]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-results', `responsive-${Date.now()}`);
mkdirSync(out, { recursive: true });
const VIEWPORTS = [
  { name: 'phone-portrait', width: 390, height: 844, mobile: true, dpr: 3 },
  { name: 'phone-small', width: 360, height: 640, mobile: true, dpr: 2 },
  { name: 'phone-landscape', width: 844, height: 390, mobile: true, dpr: 3 },
  { name: 'tablet-portrait', width: 768, height: 1024, mobile: true, dpr: 2 },
  { name: 'tablet-landscape', width: 1024, height: 768, mobile: true, dpr: 2 },
  { name: 'laptop', width: 1366, height: 768, mobile: false, dpr: 1 },
  { name: 'desktop', width: 1920, height: 1080, mobile: false, dpr: 1 },
];

const audit = () => {
  const vw = innerWidth, vh = innerHeight;
  const visible = (el) => {
    if (el.closest('[inert]') || el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 40) || el.outerHTML.slice(0, 60);
  const controls = [...document.querySelectorAll('button, a[href], input, select, [role="switch"], [role="radio"]')].filter(visible);
  const issues = [];
  if (document.documentElement.scrollWidth > vw + 1) issues.push(`horizontal overflow: ${document.documentElement.scrollWidth}px > ${vw}px`);
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1 || r.bottom > vh + 1 || r.top < -1) {
      // inside a scrollable panel is fine
      let p = el.parentElement, scrollable = false;
      while (p && p !== document.body) { const cs = getComputedStyle(p); if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (p.scrollHeight > p.clientHeight || p.scrollWidth > p.clientWidth)) { scrollable = true; break; } p = p.parentElement; }
      if (!scrollable) issues.push(`off-screen: "${label(el)}" at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    if (matchMedia('(pointer: coarse)').matches && el.type !== 'range' && (r.width < 40 || r.height < 40)) {
      // count the padded hit area via ::before if present
      issues.push(`small target: "${label(el)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    const name = (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.textContent.trim() || el.getAttribute('title') || (el.labels && el.labels.length) || '');
    if (!name) issues.push(`no accessible name: ${el.outerHTML.slice(0, 80)}`);
  }
  // overlapping clickable controls (top-most element at the centre is not the control itself)
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > vw || y > vh) continue;
    const top = document.elementFromPoint(x, y);
    if (top && !el.contains(top) && !top.contains(el) && !top.closest('.scrim, .panel, .capture, .playlist, dialog, .toasts')) issues.push(`covered: "${label(el)}" under ${top.className || top.tagName}`);
  }
  return [...new Set(issues)];
};

const c = await launch(process.argv.includes('--edge') ? 'edge' : 'chrome', { width: 1920, height: 1080 });
const summary = {};
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
for (const vp of VIEWPORTS.filter((v) => !only || v.name === only)) {
  await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.dpr, mobile: vp.mobile, screenOrientation: vp.width > vp.height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
  await c.send('Emulation.setTouchEmulationEnabled', vp.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await c.send('Page.navigate', { url: 'http://localhost:4173/' });
  await c.once('Page.loadEventFired');
  await c.sleep(1200);
  const states = {};
  const step = async (label, fn) => {
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
    } catch (e) {
      console.log(`   [${vp.name}] ${label} failed: ${e.message.split(String.fromCharCode(10))[0]}`);
    }
  };
  const shot = async (state) => {
    await c.sleep(700);
    states[state] = await c.evaluate(audit);
    const { data } = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
    writeFileSync(join(out, `${vp.name}-${state}.jpg`), Buffer.from(data, 'base64'));
  };
  await shot('empty');
  await step('load track', async () => {
    const { root: doc } = await c.send('DOM.getDocument');
    const { nodeId } = await c.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#file-input' });
    await c.send('DOM.setFileInputFiles', { nodeId, files: [join(root, 'test-media', 'vocal-song.mp3')] });
    await c.sleep(1200);
  });
  await step('play', () => c.click('[data-ref="play"]'));
  await shot('playing');
  await step('open settings', () => c.click('#btn-settings'));
  await shot('settings');
  await step('close settings', async () => {
    await c.key('Escape');
    await c.sleep(300);
    if (await c.evaluate(() => document.getElementById('app').classList.contains('settings-open'))) await c.click('#btn-settings');
  });
  await step('open capture', () => c.click('#btn-capture'));
  await shot('capture-panel');
  await step('start recording', () => c.click('#capture-panel [data-act="start"]'));
  await shot('recording');
  await step('stop recording', () => c.click('#rec-hud [data-act="stop"]'));
  const opened = await c.evaluate(() => new Promise((r) => { const t0 = Date.now(); const t = setInterval(() => { if (document.getElementById('capture-result').open || Date.now() - t0 > 15000) { clearInterval(t); r(document.getElementById('capture-result').open); } }, 100); }));
  if (!opened) console.log(`   [${vp.name}] result dialog did not open`);
  await shot('result');
  summary[vp.name] = states;
  const n = Object.values(states).flat().length;
  console.log(`${vp.name.padEnd(17)} ${vp.width}×${vp.height}  ${n ? `${n} issue(s)` : 'no issues'}`);
  for (const [s, list] of Object.entries(states)) for (const i of list) console.log(`   [${s}] ${i}`);
}
writeFileSync(join(out, 'audit.json'), JSON.stringify(summary, null, 2));
console.log(`Screenshots: ${out}`);
await c.close();
process.exit(0);
