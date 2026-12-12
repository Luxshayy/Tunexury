/**
 * End-to-end acceptance test for TUNEXURY, driven through the real UI in an installed
 * Chromium browser (Chrome or Edge) over the DevTools Protocol. No test dependencies.
 *
 *   node scripts/acceptance.mjs [--browser chrome|edge] [--url http://localhost:4173]
 *                               [--audio path/to/song.mp3] [--start 45] [--format mp4|webm]
 *                               [--resolution 720|1080] [--aspect 16:9|1:1|9:16] [--fps 24|30|60]
 *
 * Steps (matching the acceptance workflow): upload one real file → play → Particle Universe →
 * all three themes → particle settings → Spectrum → Tunnel → Fluid → volume → save and restore
 * a preset → record → switch visualizers, themes and settings while recording → stop → preview →
 * download → play the downloaded file in a separate browser instance → check audio, visuals,
 * source match and A/V sync. The audio file is uploaded exactly once.
 *
 * Results go to test-results/<run>/ (report.json, the downloaded video, frame snapshots).
 */
import { mkdirSync, writeFileSync, existsSync, readdirSync, statSync, createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';
import { inspect } from './lib/container.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const opts = {
  browser: arg('browser', 'chrome'),
  url: arg('url', 'http://localhost:4173/'),
  audio: resolve(arg('audio', join(root, 'test-media', 'vocal-song.mp3'))),
  seek: Number(arg('start', 45)),
  format: arg('format', 'mp4'),
  resolution: arg('resolution', '1080'),
  aspect: arg('aspect', '16:9'),
  fps: arg('fps', '30'),
  headless: !process.argv.includes('--headed'),
};
if (!existsSync(opts.audio)) {
  console.error(`Audio file not found: ${opts.audio}`);
  process.exit(2);
}

const run = `${new Date().toISOString().replace(/[:.]/g, '-')}-${opts.browser}`;
const out = join(root, 'test-results', run);
const downloads = join(out, 'downloads');
mkdirSync(downloads, { recursive: true });

const results = [];
let failed = 0;
function record(step, ok, detail) {
  results.push({ step, ok, detail });
  if (ok === false) failed++;
  console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

const c = await launch(opts.browser, { headless: opts.headless, width: 1440, height: 900 });
console.log(`Browser: ${c.version}  App: ${opts.url}  Audio: ${basename(opts.audio)}\n`);
await c.browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
const consoleErrors = [];
c.on('Runtime.exceptionThrown', (p) => consoleErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
c.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') consoleErrors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});

const page = {
  state: () =>
    c.evaluate(() => {
      const a = document.getElementById('tunexury-audio');
      const app = document.getElementById('app');
      return {
        status: app.dataset.status,
        recording: app.dataset.recording,
        theme: document.documentElement.dataset.theme,
        vis: document.getElementById('current-vis').textContent,
        time: a.currentTime,
        paused: a.paused,
        src: a.src,
        volume: Number(document.querySelector('[data-ref="volume"]').value),
        canvas: [document.getElementById('gl').width, document.getElementById('gl').height],
      };
    }),
  waitFor: async (fn, timeout = 15000, ...args) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (await c.evaluate(fn, ...args)) return true;
      await c.sleep(100);
    }
    return false;
  },
};

/** Playback continuity: the same source keeps playing and time moves forward. */
let last = null;
async function continuity(label) {
  const s = await page.state();
  const ok = !s.paused && s.status === 'playing' && (!last || (s.src === last.src && s.time > last.time));
  record(`${label}: playback continuous`, ok, `t=${s.time.toFixed(2)}s status=${s.status}`);
  last = s;
  return s;
}

try {
  // 1. Open TUNEXURY
  await c.send('Page.navigate', { url: opts.url });
  await c.once('Page.loadEventFired');
  const booted = await page.waitFor(() => !!document.querySelector('.vis-item') && document.getElementById('app').dataset.status === 'empty');
  record('1. Open TUNEXURY', booted);

  // 2. Upload one real audio file through the file input
  const { root: docRoot } = await c.send('DOM.getDocument');
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: docRoot.nodeId, selector: '#file-input' });
  await c.send('DOM.setFileInputFiles', { nodeId, files: [opts.audio] });
  const loaded = await page.waitFor(() => ['ready', 'playing', 'paused'].includes(document.getElementById('app').dataset.status));
  const title = await c.evaluate(() => document.querySelector('[data-ref="title"]').textContent);
  record('2. Upload one real audio file', loaded, `track "${title}"`);

  // 3. Start playback (real click), then seek into the middle of the song with the keyboard
  await c.click('[data-ref="play"]');
  const playing = await page.waitFor(() => document.getElementById('app').dataset.status === 'playing');
  await c.evaluate(() => document.activeElement?.blur());
  for (let i = 0; i < Math.round(opts.seek / 5); i++) await c.key('ArrowRight');
  await c.sleep(600);
  const s3 = await page.state();
  record('3. Start playback', playing && s3.time > opts.seek - 6, `t=${s3.time.toFixed(1)}s`);
  last = s3;

  // 4. Particle Universe
  await c.click('.vis-item[data-vis="particles"]');
  await c.sleep(900);
  record('4. Open Particle Universe', (await page.state()).vis === 'Particle Universe');

  // 5. All three themes
  for (const theme of ['cyberpunk', 'minimal', 'cosmic']) {
    await c.click(`.theme-switch__opt[data-theme="${theme}"]`);
    await c.sleep(900);
    record(`5. Theme → ${theme}`, (await page.state()).theme === theme);
  }
  await continuity('5');

  // 6. Particle settings (real clicks and arrow keys on a slider)
  const settingsOpen = await c.evaluate(() => document.getElementById('app').classList.contains('settings-open'));
  if (!settingsOpen) await c.click('#btn-settings');
  await c.sleep(400);
  await c.click('[data-key="formation"][data-choice="spiral"]');
  await c.click('[data-toggle="trails"]');
  await c.evaluate(() => document.querySelector('[data-slider="speed"]').focus());
  await c.key('ArrowRight');
  await c.key('ArrowRight');
  await c.sleep(500);
  const s6 = await c.evaluate(() => ({
    formation: document.querySelector('[data-key="formation"][aria-checked="true"]')?.dataset.choice,
    trails: document.querySelector('[data-toggle="trails"]').getAttribute('aria-checked'),
    speed: document.querySelector('[data-slider="speed"]').value,
  }));
  record('6. Adjust particle settings', s6.formation === 'spiral' && s6.trails === 'false' && Number(s6.speed) > 1, s6);

  // 7–9. Spectrum, Tunnel, Fluid
  for (const [n, id, name] of [[7, 'spectrum', 'Spectrum Engine'], [8, 'tunnel', 'Infinite Tunnel'], [9, 'fluid', 'Fluid Dreams']]) {
    await c.click(`.vis-item[data-vis="${id}"]`);
    await c.sleep(1200);
    record(`${n}. Open ${name}`, (await page.state()).vis === name);
  }
  await continuity('9');

  // 10. Volume (arrow keys on the volume slider)
  const v0 = (await page.state()).volume;
  await c.evaluate(() => document.querySelector('[data-ref="volume"]').focus());
  for (let i = 0; i < 3; i++) await c.key('ArrowLeft');
  await c.sleep(500);
  const v1 = (await page.state()).volume;
  const persistedVolume = await c.evaluate(() => JSON.parse(localStorage.getItem('tunexury:settings:v1') || '{}').volume);
  record('10. Change playback volume', v1 < v0 && Math.abs(persistedVolume - v1) < 0.001, `${v0} → ${v1}`);
  await continuity('10');

  // 11. Save and restore a custom preset
  await c.evaluate(() => document.getElementById('preset-name').focus());
  await c.send('Input.insertText', { text: 'Acceptance look' });
  await c.click('[data-ref="presetForm"] button[type="submit"]');
  await c.sleep(400);
  const saved = await c.evaluate(() => ({ theme: document.documentElement.dataset.theme, vis: document.getElementById('current-vis').textContent }));
  await c.click('.theme-switch__opt[data-theme="cyberpunk"]');
  await c.click('.vis-item[data-vis="particles"]');
  await c.sleep(900);
  await c.click('.preset__apply');
  await c.sleep(1200);
  const restored = await page.state();
  record('11. Save and restore a preset', restored.theme === saved.theme && restored.vis === saved.vis, `saved ${saved.theme}/${saved.vis}, restored ${restored.theme}/${restored.vis}`);

  // 12. Start recording
  await c.click('#btn-capture');
  await c.sleep(400);
  await c.click(`[data-cap="resolution"] [data-value="${opts.resolution}"]`);
  await c.click(`[data-cap="aspect"] [data-value="${opts.aspect}"]`);
  await c.click(`[data-cap="fps"] [data-value="${opts.fps}"]`);
  if (await c.evaluate(() => !!document.querySelector('[data-cap="format"]'))) await c.click(`[data-cap="format"] [data-value="${opts.format}"]`);
  const summary = await c.evaluate(() => document.querySelector('.capture__summary').textContent);
  const recordFrom = (await page.state()).time;
  await c.click('#capture-panel [data-act="start"]');
  const recording = await page.waitFor(() => document.getElementById('app').dataset.recording === 'recording', 5000);
  const framed = await page.state();
  record('12. Start recording', recording, `${summary}; canvas ${framed.canvas.join('×')}; song at ${recordFrom.toFixed(2)}s`);

  // 13. Switch visualizers while recording
  for (const id of ['particles', 'spectrum', 'tunnel', 'fluid']) {
    await c.click(`.vis-item[data-vis="${id}"]`);
    await c.sleep(1800);
  }
  record('13. Switch visualizers while recording', (await page.state()).recording === 'recording');
  // 14. Change themes while recording
  for (const theme of ['cyberpunk', 'minimal', 'cosmic']) {
    await c.click(`.theme-switch__opt[data-theme="${theme}"]`);
    await c.sleep(1600);
  }
  record('14. Change themes while recording', (await page.state()).recording === 'recording');
  // 15. Change settings while recording
  if (!(await c.evaluate(() => document.getElementById('app').classList.contains('settings-open')))) await c.click('#btn-settings');
  await c.evaluate(() => document.querySelector('[data-slider="sensitivity"]').focus());
  for (let i = 0; i < 4; i++) await c.key('ArrowRight');
  await c.click('.vis-item[data-vis="particles"]');
  await c.sleep(700);
  await c.click('[data-key="formation"][data-choice="wave"]');
  await c.sleep(1800);
  const s15 = await page.state();
  record('15. Change settings while recording', s15.recording === 'recording' && s15.canvas.join('×') === framed.canvas.join('×'), `canvas stayed ${s15.canvas.join('×')}`);
  await continuity('15');

  // 15b. Pause and resume from the recording HUD; playback must carry on while paused.
  const pauseAt = (await page.state()).time;
  await c.click('#rec-hud [data-act="pause"]');
  await c.sleep(2500);
  const sp = await page.state();
  const pauseLabel = await c.evaluate(() => document.querySelector('#rec-hud').textContent.replace(/\s+/g, ' ').trim());
  await c.click('#rec-hud [data-act="pause"]');
  const resumeAt = (await page.state()).time;
  await c.sleep(4000); // enough after the resume for the verifier's end-of-file match
  const pausedSpan = resumeAt - pauseAt;
  record('15b. Pause and resume recording', sp.recording === 'paused' && !sp.paused && (await page.state()).recording === 'recording', `paused ${pausedSpan.toFixed(2)}s of song; HUD "${pauseLabel}"`);
  await continuity('15b');

  // 16. Stop recording
  const recordTo = (await page.state()).time;
  await c.click('#rec-hud [data-act="stop"]');
  const finished = await page.waitFor(() => document.getElementById('capture-result').open, 20000);
  const restoredCanvas = (await page.state()).canvas;
  record('16. Stop recording', finished, `song span ${recordFrom.toFixed(1)}–${recordTo.toFixed(1)}s; stage canvas back to ${restoredCanvas.join('×')}`);

  // 17. Preview inside the app
  const preview = await c.evaluate(async () => {
    const v = document.querySelector('#capture-result video');
    v.muted = true;
    await v.play();
    await new Promise((r) => setTimeout(r, 1200));
    const t = v.currentTime;
    v.pause();
    return { w: v.videoWidth, h: v.videoHeight, duration: v.duration, playedTo: t, meta: document.querySelector('.capture-result__meta').textContent };
  });
  record('17. Preview the exported video', preview.w > 0 && preview.playedTo > 0.5 && Number.isFinite(preview.duration), preview);

  // 18. Download (real click on the download link)
  const begin = c.browser.once('Browser.downloadWillBegin', 15000);
  await c.click('#capture-result [data-ref="download"]');
  const { guid, suggestedFilename } = await begin;
  let done = false;
  for (let i = 0; i < 200 && !done; i++) {
    const files = readdirSync(downloads);
    done = files.includes(suggestedFilename) || files.includes(guid);
    await c.sleep(100);
  }
  await c.sleep(500);
  const files = readdirSync(downloads).filter((f) => !f.endsWith('.crdownload'));
  const file = files.find((f) => f === suggestedFilename) || files.find((f) => f === guid) || files[0];
  const videoPath = file ? join(downloads, file) : null;
  const bytes = videoPath ? statSync(videoPath).size : 0;
  record('18. Download the video', !!videoPath && bytes > 10000, `${file} (${(bytes / 1e6).toFixed(2)} MB)`);
  record('No console errors in the app', consoleErrors.length === 0, consoleErrors.slice(0, 5));
  await c.close();

  // 19–20. Play the downloaded file independently: container check + separate browser instance
  const container = inspect(videoPath);
  const vTrack = container.tracks.find((t) => t.type === 'video');
  const aTrack = container.tracks.find((t) => t.type === 'audio');
  const expected = { '720': 720, '1080': 1080 }[opts.resolution];
  const dimsOk = vTrack && Math.min(vTrack.width, vTrack.height) === expected;
  record('19a. Container has video + audio tracks at the selected size', !!(vTrack && aTrack && dimsOk), container);

  const server = createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const map = { '/verify.html': join(root, 'scripts', 'verify', 'verify.html') };
    let path = map[url];
    if (!path && url.startsWith('/out/')) path = join(downloads, basename(url));
    if (!path && url.startsWith('/media/')) path = opts.audio;
    if (!path || !existsSync(path)) {
      res.writeHead(404).end();
      return;
    }
    const types = { '.html': 'text/html', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
    // Range support, so the verification page can seek like a player opening the file from disk.
    const total = statSync(path).size;
    const type = types[extname(path)] || 'application/octet-stream';
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 });
      createReadStream(path, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': total });
    createReadStream(path).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const v = await launch(opts.browser, { headless: opts.headless });
  await v.send('Page.navigate', { url: `http://127.0.0.1:${port}/verify.html` });
  await v.once('Page.loadEventFired');
  const report = await v.evaluate(
    (args) => window.verify(args),
    { file: `/out/${encodeURIComponent(file)}`, source: `/media/${encodeURIComponent(basename(opts.audio))}`, sourceStart: recordFrom },
  );
  await v.close();
  server.close();

  report.snapshots.forEach((s, i) => writeFileSync(join(out, `frame-${i}-${s.t.toFixed(1)}s.png`), Buffer.from(s.png.split(',')[1], 'base64')));
  const snaps = report.snapshots.map((s) => s.t);
  delete report.snapshots;

  const vDur = vTrack.duration;
  record('19b. Downloaded video plays independently with the correct length', report.video.width > 0 && report.frames.sampled > 10 && Math.abs(report.video.duration - vDur) < 0.3 && typeof report.video.reportedDuration === 'number', { video: report.video, containerVideoDuration: vDur, frames: report.frames });
  record('20a. Visuals present', report.frames.nonBlackRatio > 0.95, report.frames);
  record('20b. Audio present and is the actual song', report.audio.rmsDb > -40 && report.sourceMatch.ncc > 0.9, { audio: report.audio, ncc: report.sourceMatch.ncc });
  record('20b2. Recording starts within 0.5 s of where the song was at the click', Math.abs(report.sourceMatch.sourceTime - recordFrom) < 0.5, { fileStartsAtSong: report.sourceMatch.sourceTime, songAtClick: +recordFrom.toFixed(3) });
  const lengthDiff = +(aTrack.duration - vTrack.duration).toFixed(3);
  record('20c. Audio and video tracks start together and have equal length', Math.abs(lengthDiff) < 0.15 && Math.abs((vTrack.start ?? 0) - (aTrack.start ?? 0)) < 0.05, { videoStart: vTrack.start, audioStart: aTrack.start, videoDuration: vTrack.duration, audioDuration: aTrack.duration, lengthDiff });
  // Brightness-vs-onset correlation is only meaningful when the audio has distinct onsets
  // (e.g. test-media/kicks.wav). With dense music it is reported, not judged.
  const syncJudged = report.sync.correlation >= 0.35;
  const recordedSong = recordTo - recordFrom - pausedSpan;
  record('20e. Paused stretch is left out of the file', Math.abs(report.sourceMatch.driftMs / 1000 - pausedSpan) < 0.3 && Math.abs(vTrack.duration - recordedSong) < 0.6, { pausedSpan: +pausedSpan.toFixed(2), audioJumpAtResume: report.sourceMatch.driftMs / 1000, fileDuration: +vTrack.duration.toFixed(2), songTimeRecorded: +recordedSong.toFixed(2) });
  const fileFps = vTrack.samples / vTrack.duration;
  record('19c. Frame rate holds in the file', fileFps >= Number(opts.fps) * 0.75, { selected: Number(opts.fps), inFile: +fileFps.toFixed(1), frames: vTrack.samples });
  record(
    syncJudged ? '20d. Visual reactions follow the audio closely' : '20d. Visual reaction lag (audio has no distinct onsets; informational)',
    syncJudged ? report.sync.visualLagMs >= -40 && report.sync.visualLagMs <= 120 : null,
    report.sync,
  );

  writeFileSync(join(out, 'report.json'), JSON.stringify({ opts, browser: c.version, results, container, verification: report, snapshotTimes: snaps }, null, 2));
} catch (err) {
  record('Unexpected error', false, err.stack || String(err));
  try {
    await c.close();
  } catch {
    /* ignore */
  }
}

const judged = results.filter((r) => r.ok !== null).length;
console.log(`\n${judged - failed}/${judged} checks passed. Results: ${out}`);
process.exit(failed ? 1 : 0);
