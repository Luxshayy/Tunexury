/**
 * CYBERPUNK — neon geometry. Hard-edged grids, wireframe structures,
 * controlled red accents and restrained glitch artefacts.
 */
export default {
  id: 'cyberpunk',
  name: 'Cyberpunk',
  description: 'Neon grids, wireframe geometry, controlled glitch.',
  ui: {
    '--bg': '#06070b',
    '--bg-raised': '#0a0c12',
    '--surface': '#0e1119',
    '--surface-hover': '#141927',
    '--line': 'rgba(25, 230, 240, 0.12)',
    '--line-strong': 'rgba(25, 230, 240, 0.28)',
    '--text': '#e6fbff',
    '--text-dim': '#8aa3ad',
    '--text-faint': '#63808e', // ≥ 4.6:1 on --bg-raised (WCAG AA)
    '--radius': '3px',
    '--radius-sm': '2px',
    '--canvas-veil': 'linear-gradient(180deg, rgba(6,7,11,0.35) 0%, transparent 18%, transparent 82%, rgba(6,7,11,0.55) 100%)',
  },
  palettes: [
    { id: 'neon-grid', name: 'Neon grid', primary: '#19e6f0', secondary: '#ff2e88', highlight: '#ff4747', background: '#06070b' },
    { id: 'synthwave', name: 'Synthwave', primary: '#ff2e88', secondary: '#7a5cff', highlight: '#ffb547', background: '#08050d' },
    { id: 'ice', name: 'Ice', primary: '#5ce1ff', secondary: '#c04cff', highlight: '#ff4747', background: '#04070c' },
  ],
};
