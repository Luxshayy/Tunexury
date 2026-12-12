/**
 * The four visualization modes. `module` is filled in as each renderer ships
 * (Phase 3: particles + spectrum, Phase 4: tunnel + fluid). Until then the
 * VisualizationManager renders the active theme's environment on its own and
 * the UI says plainly which mode is still being built.
 *
 * Visualizer module contract (all render into the ONE shared WebGL canvas,
 * which is what Capture Studio will record):
 *   create({ renderer, palette, theme, settings }) -> instance
 *   instance.resize(width, height, pixelRatio)
 *   instance.update(frame)          // frame = shared audio + timing snapshot
 *   instance.render(renderer)
 *   instance.setPalette(palette) / setTheme(themeId) / setSettings(visual)
 *   instance.dispose()
 */
export const VISUALIZERS = [
  {
    id: 'particles',
    name: 'Particle Universe',
    short: 'Particles',
    icon: 'orbit',
    blurb: 'Thousands of particles in sphere, spiral, wave and scattered formations.',
    phase: 3,
    module: null,
  },
  {
    id: 'spectrum',
    name: 'Spectrum Engine',
    short: 'Spectrum',
    icon: 'audio-lines',
    blurb: 'Circular spectrum, frequency bars, radial waves and an oscilloscope.',
    phase: 3,
    module: null,
  },
  {
    id: 'tunnel',
    name: 'Infinite Tunnel',
    short: 'Tunnel',
    icon: 'aperture',
    blurb: 'A continuous flight through geometry that pulses with the bass.',
    phase: 4,
    module: null,
  },
  {
    id: 'fluid',
    name: 'Fluid Dreams',
    short: 'Fluid',
    icon: 'droplets',
    blurb: 'GPU fluid motion: bass expands it, treble etches the surface.',
    phase: 4,
    module: null,
  },
];

export const getVisualizer = (id) => VISUALIZERS.find((v) => v.id === id) || VISUALIZERS[0];
