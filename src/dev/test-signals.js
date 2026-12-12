/**
 * Dev-only test signals (never imported by the app; load from devtools with
 * `await import('/src/dev/test-signals.js')`). Generates WAV files with known
 * content so the analysis and visualizers can be verified without real music.
 *
 *   kick    120 BPM kick drum only (bass + beats)
 *   mid     steady 1 kHz tone (midrange only)
 *   treble  high-passed noise (treble only)
 *   mix     kick + swelling 1 kHz tone + off-beat hats
 *   pad     sustained 55 Hz bass with a slow swell (should produce no beats)
 */
export function makeWav(seconds, name, kind = 'mix', sampleRate = 44100) {
  const n = Math.round(sampleRate * seconds);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);

  const beat = sampleRate * 0.5;
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  // 4th-order-ish high-pass (two cascaded one-pole stages, twice) for clean treble noise.
  const hp = [0, 0, 0, 0];
  const prev = [0, 0, 0, 0];
  const highpass = (x) => {
    let y = x;
    for (let k = 0; k < 4; k++) {
      const out = 0.35 * (hp[k] + y - prev[k]);
      prev[k] = y;
      hp[k] = out;
      y = out;
    }
    return y;
  };

  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const bt = (i % beat) / sampleRate;
    let s = 0;
    if (kind === 'kick' || kind === 'mix') {
      s += Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-bt * 30)) * bt) * Math.exp(-bt * 7) * 0.8;
    }
    if (kind === 'mid' || kind === 'mix') {
      s += Math.sin(2 * Math.PI * 1000 * t) * 0.3 * (kind === 'mix' ? 0.5 + 0.5 * Math.sin(t * 1.3) : 1);
    }
    if (kind === 'pad') {
      s += Math.sin(2 * Math.PI * 55 * t) * 0.6 * (0.6 + 0.4 * Math.sin(t * 0.8));
    }
    if (kind === 'treble' || kind === 'mix') {
      const env = kind === 'mix' ? Math.exp(-(((i + beat / 2) % beat) / sampleRate) * 25) : 1;
      s += highpass(rnd()) * 1.2 * env;
    }
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true);
  }
  return new File([buf], name, { type: 'audio/wav' });
}

/** Feed files through the app's real drag-and-drop path. */
export function dropFiles(files) {
  const dt = new DataTransfer();
  files.forEach((f) => dt.items.add(f));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Deterministic stepping for visual checks when the preview is throttled:
 * switches mode/theme, flushes pending crossfade swaps and advances the render
 * loop at exactly 60 fps, then resumes the normal loop.
 */
export async function step(vis, theme, frames = 180) {
  const T = window.__tunexury;
  const v = T.viz;
  // Apply swaps instantly (the reduced-motion path) so no crossfade tween is in flight.
  const rm = v.reducedMotion;
  v.reducedMotion = { matches: true };
  T.store.set({ visualizer: vis, theme });
  v.reducedMotion = rm;
  v.stop();
  v.fade.value = 0;
  let now = performance.now();
  v._last = now;
  for (let i = 0; i < frames; i++) {
    now += 1000 / 60;
    v._running = true;
    v._tick(now);
    cancelAnimationFrame(v._raf);
    v._running = false;
    if (i % 20 === 0) await wait(0);
  }
  v.start();
  await wait(1200); // let the compositor present the frame before a screenshot
  return v.visualizer?.constructor.name;
}

/** Load a long mix track and start playing it (idempotent). */
export async function ensurePlaying(seconds = 240) {
  const T = window.__tunexury;
  if (!T.store.get().playlist.some((t) => t.title === 'long-mix')) {
    dropFiles([makeWav(seconds, 'long-mix.wav', 'mix')]);
    await wait(2000);
  }
  const idx = T.store.get().playlist.findIndex((t) => t.title === 'long-mix');
  if (T.store.get().track?.title !== 'long-mix' || T.player.el.paused) T.player.playAt(idx);
  await wait(1200);
}

/**
 * Load real audio from the git-ignored /test-media folder (local copies of real songs)
 * through the normal upload path. Returns the playlist titles.
 */
export async function loadTestMedia(names = ['vocal-song.mp3', 'music.mp3', 'short-clip.mp3', 'alarm.wav', 'chime.wav']) {
  const files = [];
  for (const name of names) {
    const res = await fetch(`/test-media/${name}`);
    if (!res.ok) continue;
    const type = name.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg';
    files.push(new File([await res.blob()], name, { type }));
  }
  dropFiles(files);
  await wait(2500);
  return window.__tunexury.store.get().playlist.map((t) => t.title);
}

/** Play a playlist entry whose title matches `pattern`, optionally from `at` seconds. */
export async function playTitle(pattern, at = 0) {
  const T = window.__tunexury;
  const i = T.store.get().playlist.findIndex((t) => pattern.test(t.title));
  if (i < 0) throw new Error(`No track matching ${pattern}`);
  T.player.playAt(i);
  await wait(1200);
  if (at) T.player.el.currentTime = at;
  await wait(800);
}
