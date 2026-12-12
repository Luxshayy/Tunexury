/**
 * COSMIC — deep space. Additive glowing particles, slow organic rotation,
 * wide perspective and atmospheric nebula light.
 */
export default {
  id: 'cosmic',
  name: 'Cosmic',
  description: 'Deep space, glowing particles, slow organic drift.',
  ui: {
    '--bg': '#05040c',
    '--bg-raised': '#0b0a18',
    '--surface': '#100e22',
    '--surface-hover': '#17142e',
    '--line': 'rgba(170, 155, 255, 0.10)',
    '--line-strong': 'rgba(170, 155, 255, 0.22)',
    '--text': '#ecebf7',
    '--text-dim': '#9894b4',
    '--text-faint': '#7b779b', // ≥ 4.6:1 on --bg-raised (WCAG AA)
    '--radius': '10px',
    '--radius-sm': '7px',
    '--canvas-veil': 'radial-gradient(120% 90% at 50% 40%, transparent 55%, rgba(5,4,12,0.65) 100%)',
  },
  palettes: [
    { id: 'nebula', name: 'Nebula', primary: '#8b6cff', secondary: '#3f7dff', highlight: '#e4dcff', background: '#05040c' },
    { id: 'aurora', name: 'Aurora', primary: '#6c63ff', secondary: '#2fd6c3', highlight: '#dffcf7', background: '#03060c' },
    { id: 'supernova', name: 'Supernova', primary: '#b26cff', secondary: '#ff6aa9', highlight: '#ffe3f1', background: '#07040b' },
  ],
};
