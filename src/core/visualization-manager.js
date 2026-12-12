import * as THREE from 'three';
import { gsap } from 'gsap';
import { Status } from './store.js';
import { QUALITY_PRESETS } from './settings-manager.js';
import { getPalette } from '../themes/index.js';
import { getVisualizer } from '../visualizers/registry.js';
import { CosmicEnvironment } from '../environments/cosmic-environment.js';
import { CyberpunkEnvironment } from '../environments/cyberpunk-environment.js';
import { MinimalEnvironment } from '../environments/minimal-environment.js';
import { FrameMonitor } from '../utils/performance.js';

const ENVIRONMENTS = { cosmic: CosmicEnvironment, cyberpunk: CyberpunkEnvironment, minimal: MinimalEnvironment };

// Theme palette hexes are authored in sRGB and used directly in shaders.
THREE.ColorManagement.enabled = false;

/**
 * VisualizationManager — owns the single WebGL canvas, the single render loop and
 * the per-frame audio snapshot every renderer consumes.
 *
 *  - One renderer, one canvas for the app's lifetime (Capture Studio records it).
 *  - One requestAnimationFrame loop; paused when the tab is hidden.
 *  - Theme changes swap the environment (old one fully disposed); playback and the
 *    audio graph are never touched.
 */
export class VisualizationManager {
  constructor({ canvas, store, engine }) {
    this.canvas = canvas;
    this.store = store;
    this.engine = engine;
    this.environment = null;
    this.visualizer = null;
    this._raf = 0;
    this._running = false;
    this._last = 0;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.monitor = new FrameMonitor();

    // Reused every frame — never reallocated inside the loop.
    this.frame = {
      time: 0, delta: 0, motionTime: 0, motionDelta: 0,
      level: 0, rawLevel: 0, levelRise: 0,
      frequency: null, waveform: null,
      playing: false, pointerX: 0, pointerY: 0,
      sensitivity: 1, speed: 1,
    };

    this._createRenderer();
    this._bindEvents();

    store.subscribe(['theme'], () => this._transition(() => this._buildEnvironment()));
    store.subscribe(['palettes'], (s) => this.environment?.setPalette(getPalette(s.theme, s.palettes[s.theme])));
    store.subscribe(['visual'], (s, prev) => {
      const q = s.visual.quality !== prev.visual.quality;
      const d = s.visual.density !== prev.visual.density;
      if (q) this.resize();
      if (q || d) this._scheduleRebuild();
    });

    this._buildEnvironment();
    this.resize();
    this.start();
  }

  get activeVisualizer() {
    return getVisualizer(this.store.get().visualizer);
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

  _scheduleRebuild() {
    clearTimeout(this._rebuildTimer);
    this._rebuildTimer = setTimeout(() => this._buildEnvironment(), 180);
  }

  /** Short crossfade so theme swaps read as intentional, not a flash. */
  _transition(swap) {
    if (this.reducedMotion.matches) return swap();
    gsap.killTweensOf(this.canvas);
    gsap.to(this.canvas, {
      opacity: 0, duration: 0.18, ease: 'power2.in',
      onComplete: () => {
        swap();
        gsap.to(this.canvas, { opacity: 1, duration: 0.45, ease: 'power2.out' });
      },
    });
  }

  resize() {
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent.clientWidth);
    const height = Math.max(1, parent.clientHeight);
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
    this._resizeObserver.observe(this.canvas.parentElement);

    this._onVisibility = () => (document.hidden ? this.stop() : this.start());
    document.addEventListener('visibilitychange', this._onVisibility);

    this._onPointer = (e) => {
      const r = this.canvas.getBoundingClientRect();
      this.frame.pointerX = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.frame.pointerY = ((e.clientY - r.top) / r.height) * 2 - 1;
    };
    this._onPointerLeave = () => {
      this.frame.pointerX = 0;
      this.frame.pointerY = 0;
    };
    this.canvas.parentElement.addEventListener('pointermove', this._onPointer, { passive: true });
    this.canvas.parentElement.addEventListener('pointerleave', this._onPointerLeave);

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.stop();
      this.store.set({ renderError: 'The graphics context was lost. Restoring…' });
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      this._buildEnvironment();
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

    // Shared audio snapshot (Phase 2 adds band aggregation, smoothing and beats).
    let raw = 0;
    if (this.engine.isReady) {
      f.waveform = this.engine.getWaveformData();
      f.frequency = this.engine.getFrequencyData();
      raw = f.playing ? this.engine.computeLevel() : 0;
    }
    raw = Math.min(1, raw * f.sensitivity);
    const prev = f.level;
    // Fast attack, slow release keeps motion responsive without jitter.
    const k = raw > f.level ? 1 - Math.exp(-delta * 18) : 1 - Math.exp(-delta * 3.5);
    f.level += (raw - f.level) * k;
    f.rawLevel = raw;
    f.levelRise = Math.max(0, raw - prev);

    if (this.environment) {
      this.environment.update(f);
      this.environment.render(this.renderer);
    }
    if (this.visualizer) {
      this.visualizer.update(f);
      this.visualizer.render(this.renderer);
    }
    this.monitor.sample(now);
  };

  dispose() {
    this.stop();
    clearTimeout(this._rebuildTimer);
    this._resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.environment?.dispose();
    this.visualizer?.dispose();
    this.renderer.dispose();
  }
}
