# TUNEXURY

An immersive, browser-based audio visualization studio. Upload music once, play it, and watch it
become light, geometry and motion. Vanilla JS, Three.js, Web Audio API, GSAP, Vite.

> **Status: Phases 1–4 complete.** The studio shell, the three themes, upload and playback, the shared
> audio analysis engine (bands, beats, BPM) and all four visualizers work. Every visualizer works in
> every theme. Capture Studio (recording and export) is Phase 5. With no track loaded, the stage shows
> the active theme's ambient environment.

## Run locally

Requires Node 18+ (developed on Node 24).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production bundle in dist/
npm run preview    # serve the built bundle
```

## Deploy

TUNEXURY is a static site, so no server is needed.

- **Vercel:** import the repository. The framework preset is *Vite*, the build command is `npm run build`
  and the output directory is `dist`.
- **Any static host:** run `npm run build` and upload `dist/`.

Audio files never leave the user's device. They are played from local object URLs.

## Architecture

```
src/
  main.js                      boot: builds the store and wires every module once
  core/
    audio-analyzer.js          shared analysis: bands, 128-band spectrum, waveform, beats, BPM
    store.js                   the single shared app state (observable) + explicit Status enum
    audio-engine.js            the ONE Web Audio graph (context, source, analyser, gain, record tap)
    audio-player.js            the ONE <audio> element, playlist, transport, validation, metadata
    visualization-manager.js   the ONE WebGL renderer/canvas and the ONE rAF loop
    theme-manager.js           applies theme + palette tokens to the document
    settings-manager.js        localStorage persistence, sanitising, presets
  environments/                per-theme Three.js scenes (cosmic / cyberpunk / minimal) + shared GLSL
  themes/                      theme definitions: UI tokens + 3 palettes each
  visualizers/
    registry.js                the four modes, their per-mode control schemas, settings sanitising
    theme-style.js             how each theme restyles any visualizer (sprites, blending, glow, glitch)
    particle-universe.js       Particle Universe
    spectrum-engine.js         Spectrum Engine
    infinite-tunnel.js         Infinite Tunnel
    fluid-dreams.js            Fluid Dreams (GPU fluid simulation)
  dev/test-signals.js          dev-only synthetic test tracks + frame stepping (not in the bundle)
  ui/                          navigation, player bar, playlist, settings panel, upload, toasts, shortcuts
  utils/                       icons (tree-shaken Lucide), ID3 reader, time format, frame monitor
styles/                        main · layout · components · themes · responsive
```

### Shared audio session

```
<audio> ─► MediaElementSource ─► Analyser ─┬─► Gain (volume/mute) ─► speakers
           (created once)        (shared)  └─► MediaStreamDestination (recording tap, created lazily)
```

- The `AudioContext` is created on the first user gesture (upload or play) and is **never recreated**.
  Changing tracks only swaps `<audio>.src`, so the source node, analyser and routing persist.
- The analyser sits **before** volume, so visuals keep reacting when the user turns volume down or
  mutes. The recording tap is also pre-volume, so future exports keep full-level audio.
- Volume is applied on a `GainNode` with a perceptual curve. `<audio>.volume` stays at 1.
- Autoplay restrictions are respected: playback only starts from an explicit play action, and a
  blocked `play()` returns the app to **Ready** with a message.
- Visualizers never touch the analyser. The manager runs **one analysis pass per frame**
  (`engine.analyze`) and every visualizer reads the same `frame.audio` snapshot.

### Audio analysis (Phase 2)

`AudioAnalyzer` turns the analyser's FFT (2048 points) into:

| Output | How |
| --- | --- |
| `bass` / `mid` / `treble` (0–1) | Summed power in 20–250 Hz, 250–4000 Hz and 4–14 kHz, converted to dB. A per-band noise gate sets the floor, and a running peak (~6 s release) sets the ceiling, so quiet and loud masters both reach full range while an empty band stays at 0. Each band has its own gain setting. |
| `spectrum` / `peaks` | 128 log-spaced bands (30 Hz–16 kHz) with treble tilt compensation and falling peak caps |
| `waveform` | 512 samples, aligned to a rising zero crossing so the scope doesn't jitter |
| `beat`, `beatPulse`, `bpm` | Bass onset = rise of bass energy over the last 120 ms, against an adaptive threshold, with a 260 ms refractory period. BPM is the median inter-beat interval, folded into 70–180. |
| `transient` | Broadband spectral flux per second |
| `level` | Overall loudness with auto-gain |

Smoothing is time-based attack/release (controlled by the *Smoothing* setting), and the beat
detector measures its window in seconds, so all outputs behave the same at 30, 60 or 144 fps.
While paused, values decay to rest and the BPM estimate resets.

### Visualizers (Phases 3–4)

Every visualizer implements one contract: `resize · update(frame) · render(renderer) · setTheme ·
setSettings · dispose`. Themes restyle a visualizer through `theme-style.js`, without separate
code paths. Switching mode or theme crossfades the canvas and never touches playback.

- **Particle Universe**: 3,000–70,000 GPU particles (by quality and density) morphing between sphere,
  spiral, wave and scattered formations. Bass expands the cloud, mid adds noise deformation, treble
  adds shimmer, and each beat sends a shockwave shell outward. Trails come from a fading feedback
  buffer. Drag to orbit; the pointer pushes particles away.
- **Spectrum Engine**: five styles (circular, bars, radial, scope, rings) that morph between each
  other. Mirrored instanced bars have falling peak caps, a GPU-thickened waveform ribbon, five band
  rings, and beat ripples. Cyberpunk adds a chromatic echo.
- **Infinite Tunnel**: a 3D flight along a curving path through a tunnel whose cross-section morphs
  between circle, hexagon, square and triangle. Speed follows bass, walls deform with the spectrum,
  beats send light pulses down the tunnel, warp streaks scale with velocity, and the camera banks
  into turns. Each theme has its own wall style: nebula, neon grid or graphite hairlines.
- **Fluid Dreams**: a real-time GPU stable-fluids simulation (advection, vorticity confinement,
  Jacobi pressure projection) in half-float render targets. Mid drives two emitters that stir the
  fluid, bass pushes outward from the centre with a radial burst on every beat, and treble adds fine
  splats and sharper surface lighting. Drag to stir. Each theme has its own display pass: glowing
  gas, posterised neon with scanlines, or monochrome ink. Devices without float render targets get
  a shader-only flow field instead, with a notice.

### Rendering

- One `WebGLRenderer` on one canvas for the app's lifetime. Every visualizer will render into it,
  which lets Capture Studio record a single `canvas.captureStream()`.
- Theme changes crossfade the canvas and swap the environment, fully disposing the old one
  (geometries, materials, programs). Playback is never touched.
- Particle motion runs in vertex shaders. The CPU updates uniforms only, and buffers are built once
  per environment, then rebuilt only when density or quality changes (debounced).
- The device pixel ratio is capped per quality preset (Performance 1×, Balanced 1.5×, High 2×).
  Particle counts scale with density × quality, reduced again on small screens.
- The loop pauses when the tab is hidden and handles WebGL context loss and restore.
- `prefers-reduced-motion` slows scene motion to 35%, disables glitch effects and removes UI transitions.

### Application states

`empty → loading → ready → playing ⇄ paused`, plus `error`. Each state shows text and an icon
shape in the status chip, the play button's icon or spinner, and toasts for errors. Colour is
never the only signal. The `recording` and `exporting` states are defined in the store for Phase 5.

## Keyboard

| Key | Action |
| --- | --- |
| Space | Play / pause |
| ← / → | Seek 5 s |
| M | Mute |
| F | Fullscreen |
| S | Studio settings |
| L | Playlist |
| T | Next environment |
| 1–4 | Particle Universe, Spectrum Engine, Infinite Tunnel, Fluid Dreams |

## Testing helpers (dev only)

`src/dev/test-signals.js` generates WAV files with known content (`kick`, `mid`, `treble`, `mix`,
`pad`), drops them through the real upload path, and can step the render loop at a fixed 60 fps.
From the dev-server console:

```js
const d = await import('/src/dev/test-signals.js');
await d.ensurePlaying();             // loads and plays a 4-minute synthetic mix
await d.step('tunnel', 'minimal');   // switch and render 180 deterministic frames
```

## Known limitations

- Beat detection is tuned for music with a clear low-end pulse. Beatless ambient material produces few
  or no beats, but the bands still drive the visuals. BPM is an estimate (median interval, 70–180).
- Fluid Dreams needs WebGL2 float render targets for the full simulation. Older devices get the
  simplified shader flow field.
- Recording and export (Capture Studio) are Phase 5. The audio tap for it already exists in the engine.
- Embedded metadata is read from ID3v2.3/2.4 tags in MP3s. Other formats use "Artist - Title"
  filename parsing.
- OGG playback depends on the browser (for example, older Safari versions). Unsupported files are
  rejected with a message.
- Tested in Chromium only so far. Firefox and Safari testing is scheduled for Phase 6.
- Performance was measured on one desktop GPU. Mobile GPUs still need on-device profiling, and the
  Performance quality preset is the fallback for weak devices.
