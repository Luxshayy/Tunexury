import * as THREE from 'three';
import { gsap } from 'gsap';
import { Status } from './store.js';
import { QUALITY_PRESETS } from './settings-manager.js';
import { getPalette } from '../themes/index.js';
import { getVisualizer } from '../visualizers/registry.js';
import { SPECTRUM_BANDS, WAVEFORM_SIZE } from './audio-analyzer.js';
import { CosmicEnvironment } from '../environments/cosmic-environment.js';
import { CyberpunkEnvironment } from '../environments/cyberpunk-environment.js';
import { MinimalEnvironment } from '../environments/minimal-environment.js';
import { FrameMonitor } from '../utils/performance.js';

const ENVIRONMENTS = { cosmic: CosmicEnvironment, cyberpunk: CyberpunkEnvironment, minimal: MinimalEnvironment };

// Theme palette hexes are authored in sRGB and used directly in shaders.
THREE.ColorManagement.enabled = false;

/** Silent analysis used before the AudioContext exists (same shape as the real one). */
function silentAnalysis() {
  return {
    level: 0, bass: 0, mid: 0, treble: 0, bassRaw: 0, midRaw: 0, trebleRaw: 0,
    spectrum: new Float32Array(SPECTRUM_BANDS), peaks: new Float32Array(SPECTRUM_BANDS),
    waveform: new Float32Array(WAVEFORM_SIZE),
    beat: false, beatPulse: 0, beatCount: 0, bpm: 0, transient: 0,
  };
}

/**
 * VisualizationManager — owns the single WebGL canvas, the single render loop and
 * the per-frame audio snapshot every renderer consumes.
 *
 *  - One renderer, one canvas for the app's lifetime (Capture Studio records it).
 *  - One requestAnimationFrame loop; paused when the tab is hidden.
 *  - One shared analysis pass per frame (engine.analyze) → frame.audio.
 *  - With no track loaded the theme environment plays as an ambient landing scene.
 *    With a track, the active visualizer renders over the theme's backdrop.
 *  - Theme and visualizer changes swap GPU resources (old ones fully disposed);
 *    playback and the audio graph are never touched.
 */
export class VisualizationManager {
  constructor({ canvas, store, engine, notify }) {
    this.canvas = canvas;
    this.stage = canvas.parentElement;
    this.store = store;
    this.engine = engine;
    this.notify = notify;
    this.environment = null;
    this.visualizer = null;
    this.visualizerId = null;
    this._raf = 0;
    this._running = false;
    this._last = 0;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.monitor = new FrameMonitor();
    this.silent = silentAnalysis();

    // Reused every frame — never reallocated inside the loop.
    this.frame = {
      time: 0, delta: 0, motionTime: 0, motionDelta: 0,
      level: 0, levelRise: 0, audio: this.silent,
      playing: false,
      pointerX: 0, pointerY: 0, pointerActive: false, pointerDown: false, dragX: 0, dragY: 0,
      sensitivity: 1, speed: 1, reducedMotion: this.reducedMotion.matches,
    };

    this._createRenderer();
    this._bindEvents();
    this._syncAnalysisOptions(store.get().visual);

    store.subscribe(['theme'], () => this._transition(() => {
      this._buildEnvironment();
      const s = this.store.get();
      this.visualizer?.setTheme(s.theme, getPalette(s.theme, s.palettes[s.theme]));
    }, 'theme'));
    store.subscribe(['palettes'], (s) => {
      const palette = getPalette(s.theme, s.palettes[s.theme]);
      this.environment?.setPalette(palette);
      this.visualizer?.setTheme(s.theme, palette);
    });
    store.subscribe(['visual'], (s, prev) => {
      this._syncAnalysisOptions(s.visual);
      const q = s.visual.quality !== prev.visual.quality;
      const d = s.visual.density !== prev.visual.density;
      if (q) this.resize();
      if (q || d) this._scheduleRebuild();
    });
    store.subscribe(['vis'], (s) => this.visualizer?.setSettings(s.vis[this.visualizerId]));
    store.subscribe(['visualizer'], () => this._transition(() => this._buildVisualizer(), 'visualizer'));
    store.subscribe(['track'], (s, prev) => {
      if (!!s.track !== !!prev.track) this._transition(() => {}, 'track');
    });

    this._buildEnvironment();
    this._buildVisualizer();
    this.resize();
    this.start();
  }

  get ambient() {
    return !this.store.get().track || !this.visualizer;
  }

  _syncAnalysisOptions(v) {
    this.engine.setAnalysisOptions({
      sensitivity: v.sensitivity, smoothing: v.smoothing,
      bassGain: v.bassGain, midGain: v.midGain, trebleGain: v.trebleGain,
    });
  }

  _createRenderer() {
    const quality = QUALITY_PRESETS[this.store.get().visual.quality];
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: quality.antialias,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x000000, 1);
  }

  _particleBudget() {
    const { density, quality } = this.store.get().visual;
    const small = Math.min(window.innerWidth, window.innerHeight) < 600 ? 0.6 : 1;
    return density * QUALITY_PRESETS[quality].particleScale * small;
  }

  _buildEnvironment() {
    const s = this.store.get();
    if (this.environment) this.environment.dispose();
    const Env = ENVIRONMENTS[s.theme] || CosmicEnvironment;
    this.environment = new Env({
      palette: getPalette(s.theme, s.palettes[s.theme]),
      particleBudget: this._particleBudget(),
      reducedMotion: this.reducedMotion.matches,
    });
    const { width, height, pixelRatio } = this._size || { width: 1, height: 1, pixelRatio: 1 };
    this.environment.resize(width, height, pixelRatio);
  }

  _buildVisualizer() {
    const s = this.store.get();
    const def = getVisualizer(s.visualizer);
    if (this.visualizer) {
      this.visualizer.dispose();
      this.visualizer = null;
    }
    this.visualizerId = def.id;
    try {
      this.visualizer = new def.module({
        renderer: this.renderer,
        stage: this.stage,
        theme: s.theme,
        palette: getPalette(s.theme, s.palettes[s.theme]),
        settings: s.vis[def.id],
        visual: s.visual,
        budget: this._particleBudget(),
        quality: s.visual.quality,
        reducedMotion: this.reducedMotion.matches,
      });
      const { width, height, pixelRatio } = this._size || { width: 1, height: 1, pixelRatio: 1 };
      this.visualizer.resize(width, height, pixelRatio);
      this._setVisualizerMessage(this.visualizer.notice || null);
    } catch (err) {
      console.error(err);
      this.visualizer = null;
      this._setVisualizerMessage(`${def.name} couldn't start on this device (${err.message}). Showing the theme environment instead.`);
    }
  }

  /** Messages owned by the active visualizer replace each other but never hide other render errors. */
  _setVisualizerMessage(message) {
    const current = this.store.get().renderError;
    if (current && current !== this._visualizerMessage) return;
    this._visualizerMessage = message;
    this.store.set({ renderError: message });
  }

  _scheduleRebuild() {
    clearTimeout(this._rebuildTimer);
    this._rebuildTimer = setTimeout(() => {
      this._buildEnvironment();
      this._buildVisualizer();
    }, 200);
  }

  /** Short crossfade so swaps read as intentional, not a flash. */
  _transition(swap, key = 'default') {
    if (this.reducedMotion.matches) return swap();
    // Swaps queue up: a newer transition restarts the fade but never drops an earlier
    // swap (e.g. theme + visualizer changing together, or rapid switching).
    this._pendingSwaps ??= new Map();
    this._pendingSwaps.set(key, swap); // latest swap per kind wins
    gsap.killTweensOf(this.canvas);
    gsap.to(this.canvas, {
      opacity: 0, duration: 0.18, ease: 'power2.in',
      onComplete: () => {
        const swaps = [...this._pendingSwaps.values()];
        this._pendingSwaps.clear();
        swaps.forEach((fn) => fn());
        gsap.to(this.canvas, { opacity: 1, duration: 0.45, ease: 'power2.out' });
      },
    });
  }

  resize() {
    const width = Math.max(1, this.stage.clientWidth);
    const height = Math.max(1, this.stage.clientHeight);
    const maxRatio = QUALITY_PRESETS[this.store.get().visual.quality].maxPixelRatio;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, maxRatio);
    this._size = { width, height, pixelRatio };
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.environment?.resize(width, height, pixelRatio);
    this.visualizer?.resize(width, height, pixelRatio);
  }

  _bindEvents() {
    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.stage);

    this._onVisibility = () => (document.hidden ? this.stop() : this.start());
    document.addEventListener('visibilitychange', this._onVisibility);

    const f = this.frame;
    let lastX = 0;
    let lastY = 0;
    this._onPointerMove = (e) => {
      const r = this.canvas.getBoundingClientRect();
      f.pointerX = ((e.clientX - r.left) / r.width) * 2 - 1;
      f.pointerY = ((e.clientY - r.top) / r.height) * 2 - 1;
      f.pointerActive = true;
      if (f.pointerDown) {
        f.dragX += (e.clientX - lastX) / r.width;
        f.dragY += (e.clientY - lastY) / r.height;
      }
      lastX = e.clientX;
      lastY = e.clientY;
    };
    this._onPointerDown = (e) => {
      if (e.target !== this.canvas) return; // ignore clicks on overlays
      f.pointerDown = true;
      lastX = e.clientX;
      lastY = e.clientY;
      this._onPointerMove(e);
    };
    this._onPointerUp = () => {
      f.pointerDown = false;
    };
    this._onPointerLeave = () => {
      f.pointerActive = false;
      f.pointerDown = false;
      f.pointerX = 0;
      f.pointerY = 0;
    };
    this.stage.addEventListener('pointermove', this._onPointerMove, { passive: true });
    this.stage.addEventListener('pointerdown', this._onPointerDown, { passive: true });
    window.addEventListener('pointerup', this._onPointerUp, { passive: true });
    this.stage.addEventListener('pointerleave', this._onPointerLeave);

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.stop();
      this.store.set({ renderError: 'The graphics context was lost. Restoring…' });
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this._buildEnvironment();
      this._buildVisualizer();
      this.resize();
      this.start();
      this.store.set({ renderError: null });
    });
  }

  start() {
    if (this._running || document.hidden) return;
    this._running = true;
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._tick);
  }

  stop() {
    this._running = false;
    cancelAnimationFrame(this._raf);
  }

  _tick = (now) => {
    if (!this._running) return;
    this._raf = requestAnimationFrame(this._tick);

    const f = this.frame;
    const s = this.store.get();
    const delta = Math.min(0.05, (now - this._last) / 1000);
    this._last = now;

    const motionScale = s.visual.speed * (this.reducedMotion.matches ? 0.35 : 1);
    f.delta = delta;
    f.time += delta;
    f.motionDelta = delta * motionScale;
    f.motionTime += f.motionDelta;
    f.sensitivity = s.visual.sensitivity;
    f.speed = s.visual.speed;
    f.playing = s.status === Status.PLAYING;
    f.reducedMotion = this.reducedMotion.matches;

    // The one shared analysis pass for this frame.
    const audio = this.engine.analyze(delta, f.playing) || this.silent;
    f.audio = audio;
    f.levelRise = Math.max(0, audio.level - f.level);
    f.level = audio.level;

    const env = this.environment;
    if (env) env.update(f);
    if (this.ambient) {
      env?.render(this.renderer);
    } else {
      if (env) env.renderBackdrop(this.renderer);
      else this.renderer.clear();
      this.visualizer.update(f);
      this.visualizer.render(this.renderer);
    }
    f.dragX = 0;
    f.dragY = 0;
    this.monitor.sample(now);
  };

  dispose() {
    this.stop();
    clearTimeout(this._rebuildTimer);
    this._resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('pointerup', this._onPointerUp);
    this.environment?.dispose();
    this.visualizer?.dispose();
    this.renderer.dispose();
  }
}
