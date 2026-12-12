import { THEMES, getPalette } from '../themes/index.js';

/**
 * Applies the active theme + palette to the document (CSS custom properties,
 * data-theme attribute, browser chrome colour). The 3D environment reacts to the
 * same store keys through the VisualizationManager.
 */
export class ThemeManager {
  constructor(store) {
    this.store = store;
    this.root = document.documentElement;
    this.metaTheme = document.querySelector('meta[name="theme-color"]');
    store.subscribe(['theme', 'palettes'], (s) => this.apply(s.theme, s.palettes[s.theme]), { immediate: true });
  }

  get current() {
    const s = this.store.get();
    return { theme: THEMES[s.theme], palette: getPalette(s.theme, s.palettes[s.theme]) };
  }

  apply(themeId, paletteId) {
    const theme = THEMES[themeId];
    const palette = getPalette(themeId, paletteId);
    const style = this.root.style;
    for (const [k, v] of Object.entries(theme.ui)) style.setProperty(k, v);
    style.setProperty('--accent', palette.primary);
    style.setProperty('--accent-2', palette.secondary);
    style.setProperty('--accent-3', palette.highlight);
    style.setProperty('--accent-rgb', hexToRgb(palette.primary));
    style.setProperty('--accent-2-rgb', hexToRgb(palette.secondary));
    style.setProperty('--on-accent', luminance(palette.primary) > 0.55 ? '#101114' : '#ffffff');
    this.root.dataset.theme = themeId;
    if (this.metaTheme) this.metaTheme.setAttribute('content', theme.ui['--bg']);
  }

  setTheme(themeId) {
    if (THEMES[themeId]) this.store.set({ theme: themeId });
  }

  setPalette(paletteId) {
    const s = this.store.get();
    this.store.set({ palettes: { ...s.palettes, [s.theme]: paletteId } });
  }
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}
