import cosmic from './cosmic.js';
import cyberpunk from './cyberpunk.js';
import minimal from './minimal-luxury.js';

export const THEMES = { cosmic, cyberpunk, minimal };
export const THEME_ORDER = ['cosmic', 'cyberpunk', 'minimal'];

export function getPalette(themeId, paletteId) {
  const theme = THEMES[themeId] || cosmic;
  return theme.palettes.find((p) => p.id === paletteId) || theme.palettes[0];
}
