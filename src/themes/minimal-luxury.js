/**
 * MINIMAL LUXURY — graphite and light. Sparse composition, hairline geometry,
 * slow precise motion, monochrome with one muted accent.
 */
export default {
  id: 'minimal',
  name: 'Minimal Luxury',
  description: 'Graphite, hairline geometry, quiet precise motion.',
  ui: {
    '--bg': '#141518',
    '--bg-raised': '#1a1b1f',
    '--surface': '#202125',
    '--surface-hover': '#28292e',
    '--line': 'rgba(255, 255, 255, 0.07)',
    '--line-strong': 'rgba(255, 255, 255, 0.16)',
    '--text': '#ededea',
    '--text-dim': '#9d9ea3',
    '--text-faint': '#83848a', // ≥ 4.6:1 on --bg-raised (WCAG AA)
    '--radius': '6px',
    '--radius-sm': '4px',
    '--canvas-veil': 'radial-gradient(140% 100% at 50% 50%, transparent 60%, rgba(20,21,24,0.55) 100%)',
  },
  palettes: [
    { id: 'graphite', name: 'Graphite', primary: '#ecece8', secondary: '#8e9095', highlight: '#b9c4bb', background: '#141518' },
    { id: 'sage', name: 'Sage', primary: '#e6e7e1', secondary: '#8fa99a', highlight: '#c9d8cd', background: '#131614' },
    { id: 'slate', name: 'Slate', primary: '#e4e7eb', secondary: '#7e90a4', highlight: '#c7d1dc', background: '#121418' },
  ],
};
