# TUNEXURY

An immersive, browser-based audio visualization studio. Upload music once, play it, and watch it
become light, geometry and motion. Switch between four visualizers and three environments while the
song keeps playing, then record what's on stage, with the song's audio, as an MP4 or WebM video.

Everything runs in the browser. Audio files never leave the device: they play from local object URLs,
and recordings are encoded locally.

## Features

- **Four visualizers**, each fully themed by every environment:
  - **Particle Universe**: 3,000–70,000 GPU particles morphing between sphere, spiral, wave and
    scattered formations. Bass expands the cloud, mid deforms it, treble adds shimmer, and beats send
    shockwave shells. Trails, orbit by drag, and a pointer push.
  - **Spectrum Engine**: five styles (circular, bars, radial, scope, rings) that morph between each
    other, with falling peak caps, a waveform ribbon, band rings and beat ripples.
  - **Infinite Tunnel**: a 3D flight through a morphing tunnel. Speed follows bass, walls follow the
    spectrum, and beats send light pulses.
  - **Fluid Dreams**: a real-time GPU stable-fluids simulation, stirred by mid, pushed by bass, and
    detailed by treble.
- **Three environments**: Cosmic, Cyberpunk and Minimal Luxury. Each has three colour palettes, its own
  3D backdrop and UI tokens.
- **Player**: multi-file upload (button, drop, or picker), playlist, shuffle, repeat, seek, volume and
  ID3 metadata with cover art.
- **Studio settings**: per-visualizer controls; sensitivity, smoothing and per-band response; speed,
  density and quality presets; saved custom presets. All of it persists locally.
- **Capture Studio**: record the stage with the song's audio. 720p or 1080p, 16:9, 1:1 or 9:16,
  24/30/60 fps, MP4 or WebM. Pause and resume, switch anything while recording, preview, then download.
- **Responsive**: purpose-built phone layouts (bottom navigation, bottom sheets, thumb-reach recording
  HUD), tablet and desktop layouts, in portrait and landscape.
- **Accessible**: full keyboard control with visible focus, radio groups with arrow keys, labelled
  controls, WCAG AA text contrast, touch targets of 40 px or larger on touch devices, and
  `prefers-reduced-motion` support.

## Stack

Vanilla JavaScript (ES modules), [Three.js](https://threejs.org/) 0.187 (WebGL2), Web Audio API,
MediaRecorder, [GSAP](https://gsap.com/) 3 for transitions, [Lucide](https://lucide.dev/) icons
(tree-shaken), Manrope and Michroma fonts (self-hosted via Fontsource), and [Vite](https://vite.dev/) 8.
There is no framework and no backend.

## Install, develop, build

Requires Node 18+ (developed on Node 24).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production bundle in dist/
npm run preview    # serve the built bundle on http://localhost:4173
```

## Deploy

TUNEXURY is a static site, so no server is needed.

- **GitHub Pages (set up):** `.github/workflows/deploy.yml` builds and deploys on every push to
  `main`. In the repository's *Settings › Pages*, set *Source* to **GitHub Actions**. The live site is
  https://luxshayy.github.io/Tunexury/. The build uses relative asset paths (`base: './'`), so it works
  from a sub-folder.
- **Vercel:** import the repository. The framework preset is *Vite*, the build command is
  `npm run build` and the output directory is `dist`.
- **Netlify, Cloudflare Pages, GitHub Pages or any static host:** run `npm run build` and publish `dist/`.
- Serve over **HTTPS**. Browsers only allow some APIs on secure origins (localhost counts as secure).

## Architecture

```
src/
  main.js                      boot: builds the store and wires every module once
  core/
    store.js                   the single shared app state (observable) + Status / RecordingState enums
    audio-engine.js            the ONE Web Audio graph (context, source, analyser, gain, record tap)
    audio-analyzer.js          shared analysis: bands, 128-band spectrum, waveform, beats, BPM
    audio-player.js            the ONE <audio> element, playlist, transport, validation, metadata
    visualization-manager.js   the ONE WebGL renderer/canvas, the ONE rAF loop, framed export mode,
                               in-canvas crossfades, frame-time resolution governor
    capture-recorder.js        Capture Studio engine: format detection, MediaRecorder session, result
    theme-manager.js           applies theme + palette tokens to the document
    settings-manager.js        localStorage persistence, sanitising, presets, capture options
  environments/                per-theme Three.js backdrops (cosmic / cyberpunk / minimal) + shared GLSL
  themes/                      theme definitions: UI tokens + 3 palettes each
  visualizers/                 registry, theme styling, and the four visualizers
  ui/                          navigation, player bar, playlist, settings panel, capture studio,
                               upload, toasts, shortcuts
  utils/                       icons, ID3 reader, time format, WebM/MP4 duration writers
  dev/test-signals.js          dev-only synthetic tracks and frame stepping (not in the bundle)
styles/                        main · layout · components · themes · responsive
scripts/                       browser-automation test tools (see Testing)
```

### One shared audio session

```
<audio> ─► MediaElementSource ─► Analyser ─┬─► Gain (volume/mute) ─► speakers
           (created once)        (shared)  └─► MediaStreamDestination (recording tap, created lazily)
```

- The `AudioContext` is created on the first user gesture and is **never recreated**. Changing tracks
  only swaps `<audio>.src`.
- The analyser and the recording tap sit **before** volume. Visuals keep reacting, and recordings keep
  full-level audio, even when the user turns the volume down or mutes.
- There is no second playback pipeline. The recorder takes a clone of the tap's track, so stopping a
  recording never touches playback.
- The manager runs **one analysis pass per frame**, and every visualizer reads the same snapshot.

### Audio analysis

`AudioAnalyzer` turns the analyser's 2048-point FFT into:

| Output | How |
| --- | --- |
| `bass` / `mid` / `treble` (0–1) | Summed power in 20–250 Hz, 250–4000 Hz and 4–14 kHz, in dB. The ceiling is a running peak (~6 s release). The floor is adaptive: it follows the band's recent level (falls in 0.25 s, rises in 3 s, or 0.35 s in the first 2 s after a start). Above a per-band noise gate, that keeps dense, loud masters from sitting at 1.0, while an empty band stays at 0. |
| `spectrum` / `peaks` | 128 log-spaced bands (30 Hz–16 kHz) with treble tilt compensation and falling peak caps |
| `waveform` | 512 samples, aligned to a rising zero crossing |
| `beat`, `beatPulse`, `bpm` | Bass onset (rise over 120 ms against an adaptive threshold, 260 ms refractory period). BPM is the median interval, folded into 78–156 to avoid octave flips. |
| `transient`, `level` | Broadband spectral flux; overall loudness with auto-gain |

All smoothing is time-based, so outputs behave the same at 30, 60 or 144 fps.

### Rendering

- One `WebGLRenderer` on one canvas for the app's lifetime. Visualizer and theme switches crossfade
  **inside the canvas** (a fade quad), so recordings include the transitions too.
- The device pixel ratio is capped per quality preset (Performance 1×, Balanced 1.5×, High 2×).
- **Graceful degradation:** if frames average more than 24 ms for 3 s, the render resolution steps
  down by 25% (to a minimum of 0.75× pixel ratio). It steps back up after a sustained recovery, and
  never oscillates. This never changes the preset the user picked, and it's off while recording.
- Particle size follows the canvas size, not the pixel ratio, so density and exposure look the same
  on every screen and in every export.
- The loop pauses while the tab is hidden, and the renderer survives WebGL context loss.
- Disposal is verified. Five full visualizer/theme cycles plus three recordings left GPU resources
  steady (5 geometries, 1 texture, 5 programs) and the JS heap at 22–27 MB.

### Capture Studio: how recording works

1. **Framed output.** On Start, the renderer switches to the exact export size at pixel ratio 1, for
   example 1080×1920 for 1080p 9:16. The stage shows that frame, letterboxed and outlined. What you
   see is exactly what's saved, with no stretching.
2. **Streams.** Video comes from `canvas.captureStream(fps)` on the one shared canvas. Audio is a
   clone of the engine's pre-volume `MediaStreamDestination` tap. Both go into one `MediaStream` and
   one `MediaRecorder`, with a bitrate scaled to the frame size (about 0.12 bits per pixel,
   4–24 Mbps) and 192 kbps audio.
3. **Sync.** Both tracks are live streams timestamped by the browser's media clock, and the visuals
   are driven by the same analyser that feeds the recorded audio. Nothing is re-timed afterwards.
4. **While recording,** visualizers, themes, palettes and settings can change freely. Playback
   continues, and the export size stays fixed. Pause/Resume uses `MediaRecorder.pause()`; the song
   keeps playing, and that stretch is left out of the file. Hiding the tab pauses the take
   automatically, and the app tells you when you come back.
5. **Finishing.** Data is collected in 1-second chunks. On Stop, the total duration is written into
   the file (MediaRecorder leaves it blank in live WebM and fragmented MP4, so players would otherwise
   show the wrong length and couldn't seek). The preview dialog then offers Download, Record again
   and Discard. Object URLs are revoked, and tracks and chunks are released, when a take is
   discarded or replaced.
6. **Formats.** `MediaRecorder.isTypeSupported()` picks the first working option. MP4 tries
   H.264 High + AAC, then H.264 Baseline + AAC, then generic MP4. WebM tries VP9 + Opus, then VP8,
   then H.264, then generic WebM. Auto prefers MP4. If no format works, the panel says so and Start is
   disabled.

### Application states

`empty → loading → ready → playing ⇄ paused`, plus `error`; recording adds `recording ⇄ paused →
exporting`. Each state shows text and an icon shape (status chip, play button, record HUD), and
errors are reported as toasts. Colour is never the only signal.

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
| R | Start or stop recording |
| 1–4 | Particle Universe, Spectrum Engine, Infinite Tunnel, Fluid Dreams |
| Esc | Close the open panel |

## Testing

The test tools drive the real UI in an installed Chrome or Edge over the DevTools Protocol, with no
extra dependencies. They expect the production build on port 4173 (`npm run build && npm run preview`),
and real audio files in `test-media/`. That folder is git-ignored and never shipped. Results (reports,
downloaded videos, screenshots) go to `test-results/`, which is also git-ignored.

```bash
npm run test:acceptance -- --browser chrome --format mp4 --audio test-media/song.mp3 --start 45
npm run test:acceptance -- --browser edge --format webm --resolution 720 --aspect 9:16
npm run test:responsive       # 7 viewports × 6 UI states: overflow, off-screen, touch targets, names
npm run make:kicks            # writes test-media/kicks.wav (irregular kicks over silence)
npm run test:sync -- --format mp4   # A/V lag of an export, measured with the kick track
```

`scripts/acceptance.mjs` runs the full workflow with one upload: play, all visualizers and themes,
settings, volume, preset save and restore, then record while switching everything, pause and resume,
stop, preview, and a real download. It then verifies the **downloaded file** independently:
- container tracks, codecs, size and frame count (parsed from the bytes in Node);
- playback in a separate browser instance;
- frames are non-black and changing;
- the decoded audio cross-correlates with the source song at the recorded position;
- the paused stretch is missing from the file, as it should be;
- audio and video tracks start together.

`src/dev/test-signals.js` (dev server only) generates WAVs with known content and can step the render
loop deterministically:

```js
const d = await import('/src/dev/test-signals.js');
await d.ensurePlaying();             // loads and plays a synthetic mix
await d.step('tunnel', 'minimal');   // switch and render 180 deterministic frames
```

## Browser compatibility

| Browser | Status |
| --- | --- |
| Chrome 158 (Windows) | **Tested.** Full acceptance passes; MP4 and WebM exports verified. |
| Edge 159 (Windows) | **Tested.** Full acceptance passes; MP4 and WebM exports verified. |
| Firefox | **Not tested** (not available on the test machine). The code uses standard APIs: Firefox records WebM (VP8/VP9 + Opus) and has no MP4 recording, so Auto picks WebM. WebGL2 float render targets are supported. |
| Safari / iOS | **Not tested** (no Apple device was available). Safari 14.1+ supports MediaRecorder, and MP4 is its native format. iPhone Safari has no element fullscreen, so the button is hidden on narrow phones. |

Phone and tablet layouts were tested in **Chrome device emulation only**, not on physical devices: 390×844,
360×640, 844×390, 768×1024 and 1024×768, with touch emulation.

## Recording limitations

- **Recording happens in real time.** A 3-minute clip takes 3 minutes to record. The tab must stay
  visible; a hidden tab pauses the take automatically, because browsers throttle hidden tabs.
- **A short playback hitch at Start (Chromium).** Starting the recorder makes the shared audio output
  hesitate once:
  - **MP4:** about 0.2 s, on the first take in a page.
  - **WebM / VP9:** about 0.3–0.6 s on every take.

  This happens inside Chromium's encoder start-up; it was measured, and warm-up attempts didn't fix it
  reliably. The exported file is not affected: audio and video stay in sync, with no drift. With
  WebM/VP9, though, the take can begin up to about 1 s earlier in the song than the moment of the
  click. VP8 avoids the hitch but managed only about 7 fps on the test machine, so VP9 is preferred.
- **Frame rate depends on the device.** On the test machine (Intel UHD integrated GPU), files held
  27–28 fps at 30 fps and 54 fps at 60 fps. Slower GPUs will drop frames at 1080p/60. Use 720p or
  30 fps there.
- **Memory.** The take is held in memory until you download or discard it (about 5–8 MB per minute at
  720p, 30–45 MB per minute at 1080p). Very long takes on low-memory phones may fail; the app
  reports the failure.
- **Fragmented MP4.** MP4 output from MediaRecorder is fragmented MP4. It plays in browsers, VLC,
  QuickTime and on social platforms. Some older editors prefer a re-mux (for example
  `ffmpeg -i in.mp4 -c copy out.mp4`).
- **Only the stage is recorded,** not the UI. The audio is the song itself (pre-volume), never
  microphone or system audio.

## Known limitations

- Beat detection is tuned for music with a clear low-end pulse. Beatless material produces few beats,
  but the bands still drive the visuals. BPM is an estimate (median interval, folded into 78–156).
- Fluid Dreams needs WebGL2 float render targets for the full simulation. Devices without them get a
  simplified shader flow field, with a notice.
- Embedded metadata is read from ID3v2.3/2.4 tags in MP3s. Other formats use "Artist - Title"
  filename parsing.
- OGG playback depends on the browser (older Safari can't play it). Unsupported files are rejected
  with a message.
- Theme swatches on phones measure 40×38 px. That's above the 24 px WCAG minimum, but slightly under
  Apple's 44 pt guideline, because the top bar has to fit on 360 px screens.
- Performance was measured on one Windows laptop (Intel UHD integrated GPU). Mobile GPUs still need
  on-device profiling; the resolution governor and the Performance preset are the safety nets.
