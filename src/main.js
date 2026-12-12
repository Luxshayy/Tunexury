import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/michroma/400.css';

import '../styles/main.css';
import '../styles/layout.css';
import '../styles/components.css';
import '../styles/themes.css';
import '../styles/responsive.css';

import { createStore, Status, RecordingState } from './core/store.js';
import { AudioEngine } from './core/audio-engine.js';
import { AudioPlayer } from './core/audio-player.js';
import { SettingsManager } from './core/settings-manager.js';
import { ThemeManager } from './core/theme-manager.js';
import { VisualizationManager } from './core/visualization-manager.js';
import { CaptureRecorder } from './core/capture-recorder.js';
import { CaptureStudio } from './ui/capture-studio.js';
import { Notifier } from './ui/notifications.js';
import { Navigation, isOverlayLayout } from './ui/navigation.js';
import { PlayerControls } from './ui/player-controls.js';
import { Playlist } from './ui/playlist.js';
import { SettingsPanel } from './ui/settings-panel.js';
import { bindUpload } from './ui/upload.js';
import { bindShortcuts } from './ui/shortcuts.js';
import { hydrateIcons } from './utils/icons.js';
import { THEME_ORDER } from './themes/index.js';

function boot() {
  hydrateIcons();

  const settings = new SettingsManager();
  const saved = settings.data;

  // ── The one shared application state ──
  const store = createStore({
    status: Status.EMPTY,
    error: null,
    renderError: null,
    track: null,
    trackIndex: -1,
    playlist: [],
    currentTime: 0,
    duration: 0,
    volume: saved.volume,
    muted: false,
    repeat: saved.repeat,
    shuffle: saved.shuffle,
    theme: saved.theme,
    palettes: saved.palettes,
    visualizer: saved.visualizer,
    visual: saved.visual,
    vis: saved.vis,
    recording: RecordingState.IDLE,
    capture: saved.capture,
    captureOpen: false,
    settingsOpen: !isOverlayLayout(),
    playlistOpen: false,
  });
  settings.bind(store);

  // ── The one persistent media element + audio graph ──
  const audioEl = document.createElement('audio');
  audioEl.id = 'tunexury-audio';
  audioEl.hidden = true;
  document.body.append(audioEl);

  const notify = new Notifier(document.getElementById('toasts'));
  const engine = new AudioEngine(audioEl);
  const player = new AudioPlayer({ store, engine, notify });
  const themes = new ThemeManager(store);

  let viz;
  try {
    viz = new VisualizationManager({ canvas: document.getElementById('gl'), store, engine, notify });
  } catch (err) {
    console.error(err);
    store.set({ renderError: 'WebGL is unavailable, so visuals are off. Playback still works.' });
    viz = { monitor: { fps: 0 }, renderer: null, canvas: null, setOutputSize() {}, dispose() {} };
  }

  const app = document.getElementById('app');
  new Navigation({ store, themes, app });
  new PlayerControls({ root: document.getElementById('player'), store, player });
  new Playlist({ root: document.getElementById('playlist'), store, player });
  new SettingsPanel({ root: document.getElementById('settings-body'), store, themes, settings, notify, viz, engine });
  bindUpload({ player, store });
  const recorder = new CaptureRecorder({ store, engine, viz, notify });
  const capture = new CaptureStudio({ store, recorder, notify, settings });
  bindShortcuts({ store, player, themes, themeOrder: THEME_ORDER, capture });

  // Resume audio if the OS/browser suspended the context while we were playing.
  engine.on((type, state) => {
    if (type === 'statechange' && state === 'suspended' && store.get().status === Status.PLAYING) {
      engine.resume().catch(() => {});
    }
  });

  window.addEventListener('pagehide', () => {
    viz.dispose();
    player.dispose();
    engine.dispose();
  });

  // Devtools handle for manual testing; stripped from production builds.
  if (import.meta.env.DEV) window.__tunexury = { store, engine, player, viz, recorder, capture };
  requestAnimationFrame(() => app.classList.add('is-ready'));
}

boot();
