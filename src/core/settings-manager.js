import { THEMES } from '../themes/index.js';

const SETTINGS_KEY = 'tunexury:settings:v1';
const PRESETS_KEY = 'tunexury:presets:v1';

export const DEFAULT_VISUAL = Object.freeze({
  sensitivity: 1.0, // 0.2 – 2.5
  speed: 1.0, // 0.2 – 2.5
  density: 1.0, // 0.25 – 1.5
  quality: 'balanced', // performance | balanced | high
});

export const QUALITY_PRESETS = Object.freeze({
  performance: { label: 'Performance', maxPixelRatio: 1, particleScale: 0.5, antialias: false },
  balanced: { label: 'Balanced', maxPixelRatio: 1.5, particleScale: 1, antialias: true },
  high: { label: 'High quality', maxPixelRatio: 2, particleScale: 1.6, antialias: true },
});

export function defaultPersisted() {
  return {
    theme: 'cosmic',
    palettes: { cosmic: 'nebula', cyberpunk: 'neon-grid', minimal: 'graphite' },
    visualizer: 'particles',
    visual: { ...DEFAULT_VISUAL },
    volume: 0.8,
    repeat: 'off',
    shuffle: false,
  };
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // private mode / quota: settings just won't persist
  }
}

const clamp = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** Validate anything loaded from storage, so a bad value can never break the app. */
function sanitize(data) {
  const d = defaultPersisted();
  const out = { ...d, ...(data && typeof data === 'object' ? data : {}) };
  if (!THEMES[out.theme]) out.theme = d.theme;
  out.palettes = { ...d.palettes, ...(out.palettes || {}) };
  for (const id of Object.keys(THEMES)) {
    if (!THEMES[id].palettes.some((p) => p.id === out.palettes[id])) out.palettes[id] = d.palettes[id];
  }
  const v = { ...DEFAULT_VISUAL, ...(out.visual || {}) };
  out.visual = {
    sensitivity: clamp(v.sensitivity, 0.2, 2.5, 1),
    speed: clamp(v.speed, 0.2, 2.5, 1),
    density: clamp(v.density, 0.25, 1.5, 1),
    quality: QUALITY_PRESETS[v.quality] ? v.quality : 'balanced',
  };
  out.volume = clamp(out.volume, 0, 1, 0.8);
  if (!['off', 'all', 'one'].includes(out.repeat)) out.repeat = 'off';
  out.shuffle = !!out.shuffle;
  if (!['particles', 'spectrum', 'tunnel', 'fluid'].includes(out.visualizer)) out.visualizer = d.visualizer;
  return out;
}

/**
 * Persists the user's environment (theme, palettes, visualizer, visual settings,
 * volume, repeat/shuffle) and named presets in localStorage.
 */
export class SettingsManager {
  constructor() {
    this.data = sanitize(readJSON(SETTINGS_KEY, null));
    this._timer = null;
  }

  /** Keep storage in sync with the store (debounced). */
  bind(store) {
    store.subscribe(['theme', 'palettes', 'visualizer', 'visual', 'volume', 'repeat', 'shuffle'], (s) => {
      this.data = sanitize({
        theme: s.theme, palettes: s.palettes, visualizer: s.visualizer,
        visual: s.visual, volume: s.volume, repeat: s.repeat, shuffle: s.shuffle,
      });
      clearTimeout(this._timer);
      this._timer = setTimeout(() => writeJSON(SETTINGS_KEY, this.data), 250);
    });
  }

  /* ── Presets: a named snapshot of theme + palette + visualizer + visual settings ── */

  listPresets() {
    const list = readJSON(PRESETS_KEY, []);
    return Array.isArray(list) ? list.filter((p) => p && p.id && p.name) : [];
  }

  savePreset(name, state) {
    const trimmed = String(name || '').trim().slice(0, 40);
    if (!trimmed) throw new Error('Give the preset a name.');
    const presets = this.listPresets();
    const existing = presets.find((p) => p.name.toLowerCase() === trimmed.toLowerCase());
    const preset = {
      id: existing ? existing.id : `p${Date.now().toString(36)}`,
      name: trimmed,
      createdAt: Date.now(),
      theme: state.theme,
      palette: state.palettes[state.theme],
      visualizer: state.visualizer,
      visual: { ...state.visual },
    };
    const next = existing ? presets.map((p) => (p.id === existing.id ? preset : p)) : [...presets, preset];
    if (!writeJSON(PRESETS_KEY, next)) throw new Error('Presets could not be saved: browser storage is unavailable.');
    return { preset, replaced: !!existing };
  }

  deletePreset(id) {
    writeJSON(PRESETS_KEY, this.listPresets().filter((p) => p.id !== id));
  }

  /** Turns a preset into a store patch (validated). */
  presetToPatch(preset, state) {
    const clean = sanitize({
      ...this.data,
      theme: preset.theme,
      palettes: { ...state.palettes, [preset.theme]: preset.palette },
      visualizer: preset.visualizer,
      visual: preset.visual,
    });
    return { theme: clean.theme, palettes: clean.palettes, visualizer: clean.visualizer, visual: clean.visual };
  }
}
