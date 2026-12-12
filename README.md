# TUNEXURY

An immersive, browser-based audio visualization studio. Upload music once, play it, and watch it
become light, geometry and motion. Vanilla JS, Three.js, Web Audio API, GSAP, Vite.

> **Status: Phase 1 (foundation) complete.** The studio shell, three visual environments, upload and
> playback, playlist, settings, presets, and the shared audio architecture all work. The four
> dedicated visualizers ship in Phases 3–4, and Capture Studio (video export) in Phase 5. Until a mode's
> renderer ships, the stage says so and shows the active theme's audio-reactive environment.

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
    store.js                   the single shared app state (observable) + explicit Status enum
    audio-engine.js            the ONE Web Audio graph (context, source, analyser, gain, record tap)
    audio-player.js            the ONE <audio> element, playlist, transport, validation, metadata
    visualization-manager.js   the ONE WebGL renderer/canvas and the ONE rAF loop
    theme-manager.js           applies theme + palette tokens to the document
    settings-manager.js        localStorage persistence, sanitising, presets
  environments/                per-theme Three.js scenes (cosmic / cyberpunk / minimal) + shared GLSL
  themes/                      theme definitions: UI tokens + 3 palettes each
  visualizers/registry.js      the four modes and the visualizer module contract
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
- Visualizers read one per-frame snapshot (`frame.level`, `frame.frequency`, `frame.waveform`) that
  the manager fills from reused typed arrays. No visualizer owns an analyser.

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

## Known limitations (Phase 1)

- The four visualizer renderers are not built yet (Phases 3–4). Selecting a mode updates the UI and
  preferences, and the stage states that the mode is still being built.
- Band analysis (bass, mid and treble), beat detection and configurable smoothing arrive in Phase 2.
  Phase 1 drives the environments from overall RMS level with attack/release smoothing.
- Recording and export (Capture Studio) are Phase 5. The audio tap for it already exists in the engine.
- Embedded metadata is read from ID3v2.3/2.4 tags in MP3s. Other formats use "Artist - Title"
  filename parsing.
- OGG playback depends on the browser (for example, older Safari versions). Unsupported files are
  rejected with a message.
- Tested in Chromium only so far. Firefox and Safari testing is scheduled for Phase 6.
