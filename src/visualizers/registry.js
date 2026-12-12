import { ParticleUniverse } from './particle-universe.js';
import { SpectrumEngine } from './spectrum-engine.js';
import { InfiniteTunnel } from './infinite-tunnel.js';
import { FluidDreams } from './fluid-dreams.js';

/**
 * The four visualization modes.
 *
 * `controls` is the single schema for each mode's own settings: the settings
 * panel renders it, SettingsManager validates/persists it, presets store it.
 *
 * Visualizer contract (all render into the ONE shared WebGL canvas, which is what
 * Capture Studio records):
 *   new Module({ renderer, stage, theme, palette, settings, visual, budget, reducedMotion })
 *   .resize(width, height, pixelRatio)
 *   .update(frame)            frame.audio = shared AudioAnalyzer result
 *   .render(renderer)         draws over the already-rendered theme backdrop
 *   .setTheme(themeId, palette)
 *   .setSettings(settings)    this mode's controls
 *   .dispose()
 */
export const VISUALIZERS = [
  {
    id: 'particles',
    name: 'Particle Universe',
    short: 'Particles',
    icon: 'orbit',
    blurb: 'Thousands of particles in sphere, spiral, wave and scattered formations.',
    module: ParticleUniverse,
    controls: [
      {
        key: 'formation', type: 'choice', label: 'Formation', default: 'sphere',
        options: [['sphere', 'Sphere'], ['spiral', 'Spiral'], ['wave', 'Wave'], ['scattered', 'Scattered']],
      },
      { key: 'trails', type: 'toggle', label: 'Particle trails', hint: 'Motion trails. Turned off automatically in Performance quality.', default: true },
      { key: 'interaction', type: 'toggle', label: 'Pointer interaction', hint: 'Particles part around the pointer. Drag to orbit.', default: true },
    ],
  },
  {
    id: 'spectrum',
    name: 'Spectrum Engine',
    short: 'Spectrum',
    icon: 'audio-lines',
    blurb: 'Circular spectrum, frequency bars, radial waves and an oscilloscope.',
    module: SpectrumEngine,
    controls: [
      {
        key: 'style', type: 'choice', label: 'Style', default: 'circular',
        options: [['circular', 'Circular'], ['bars', 'Bars'], ['radial', 'Radial wave'], ['scope', 'Oscilloscope'], ['rings', 'Rings']],
      },
      { key: 'intensity', type: 'range', label: 'Visual intensity', min: 0.3, max: 2, step: 0.05, default: 1, fmt: (v) => `${Math.round(v * 100)}%` },
    ],
  },
  {
    id: 'tunnel',
    name: 'Infinite Tunnel',
    short: 'Tunnel',
    icon: 'aperture',
    blurb: 'A continuous flight through geometry that pulses with the bass.',
    module: InfiniteTunnel,
    controls: [
      {
        key: 'shape', type: 'choice', label: 'Tunnel shape', default: 'hexagon',
        options: [['circle', 'Circle'], ['hexagon', 'Hexagon'], ['square', 'Square'], ['triangle', 'Triangle']],
      },
      { key: 'flight', type: 'range', label: 'Flight speed', min: 0.25, max: 3, step: 0.05, default: 1, fmt: (v) => `${v.toFixed(2)}×` },
      { key: 'depth', type: 'range', label: 'Tunnel depth', min: 40, max: 160, step: 5, default: 90, fmt: (v) => `${Math.round(v)} m` },
    ],
  },
  {
    id: 'fluid',
    name: 'Fluid Dreams',
    short: 'Fluid',
    icon: 'droplets',
    blurb: 'GPU fluid motion: bass expands it, treble etches the surface.',
    module: FluidDreams,
    controls: [
      { key: 'intensity', type: 'range', label: 'Fluid intensity', min: 0.2, max: 2, step: 0.05, default: 1, fmt: (v) => `${Math.round(v * 100)}%` },
      { key: 'swirl', type: 'range', label: 'Swirl', hint: 'Vorticity: how tightly the fluid curls.', min: 0, max: 2, step: 0.05, default: 1, fmt: (v) => `${Math.round(v * 100)}%` },
      { key: 'interaction', type: 'toggle', label: 'Pointer interaction', hint: 'Drag across the stage to stir the fluid.', default: true },
    ],
  },
];

export const VISUALIZER_IDS = VISUALIZERS.map((v) => v.id);
export const getVisualizer = (id) => VISUALIZERS.find((v) => v.id === id) || VISUALIZERS[0];

/** Default settings for every mode: { particles: {...}, spectrum: {...}, ... } */
export function defaultVisSettings() {
  const out = {};
  for (const v of VISUALIZERS) {
    out[v.id] = Object.fromEntries(v.controls.map((c) => [c.key, c.default]));
  }
  return out;
}

/** Validate stored per-mode settings against the schema. */
export function sanitizeVisSettings(input) {
  const defaults = defaultVisSettings();
  const out = {};
  for (const v of VISUALIZERS) {
    const src = (input && typeof input === 'object' && input[v.id]) || {};
    out[v.id] = {};
    for (const c of v.controls) {
      const value = src[c.key];
      let ok = false;
      if (c.type === 'choice') ok = c.options.some(([id]) => id === value);
      else if (c.type === 'toggle') ok = typeof value === 'boolean';
      else if (c.type === 'range') ok = Number.isFinite(value) && value >= c.min && value <= c.max;
      out[v.id][c.key] = ok ? value : defaults[v.id][c.key];
    }
  }
  return out;
}
