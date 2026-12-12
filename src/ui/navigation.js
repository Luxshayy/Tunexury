import { THEMES, THEME_ORDER } from '../themes/index.js';
import { VISUALIZERS, getVisualizer } from '../visualizers/registry.js';
import { Status } from '../core/store.js';
import { icon, setIcon } from '../utils/icons.js';

const STATUS_TEXT = {
  [Status.EMPTY]: 'No track',
  [Status.LOADING]: 'Loading',
  [Status.READY]: 'Ready',
  [Status.PLAYING]: 'Playing',
  [Status.PAUSED]: 'Paused',
  [Status.ERROR]: 'Error',
};

/**
 * Top bar, visualizer navigation (sidebar + mobile bar), stage note, panel
 * toggling and fullscreen. Purely reflects / writes store state.
 */
export class Navigation {
  constructor({ store, themes, app }) {
    this.store = store;
    this.themes = themes;
    this.app = app;
    this.$ = (id) => document.getElementById(id);

    this._buildThemeSwitch();
    this._buildVisualizerLists();
    this._bindTopbar();
    this._bindPanels();

    store.subscribe(['status', 'error'], (s) => this._renderStatus(s), { immediate: true });
    store.subscribe(['visualizer'], (s) => this._renderVisualizer(s), { immediate: true });
    store.subscribe(['theme'], (s) => this._renderTheme(s), { immediate: true });
    store.subscribe(['status', 'visualizer', 'theme', 'renderError'], (s) => this._renderNote(s), { immediate: true });
    store.subscribe(['settingsOpen', 'playlistOpen'], (s) => this._renderPanels(s), { immediate: true });
  }

  /* ── Theme switch (top bar) ── */
  _buildThemeSwitch() {
    const root = this.$('theme-switch');
    root.innerHTML = '';
    for (const id of THEME_ORDER) {
      const t = THEMES[id];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-switch__opt';
      btn.dataset.theme = id;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-label', `${t.name} environment`);
      btn.dataset.tip = t.description;
      btn.innerHTML = `<span class="theme-switch__swatch" aria-hidden="true"></span><span class="theme-switch__name">${t.name}</span>`;
      btn.querySelector('.theme-switch__swatch').style.background =
        `linear-gradient(135deg, ${t.palettes[0].primary}, ${t.palettes[0].secondary})`;
      btn.addEventListener('click', () => this.themes.setTheme(id));
      root.append(btn);
    }
    // Arrow keys move between radios.
    root.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const i = THEME_ORDER.indexOf(this.store.get().theme);
      const next = THEME_ORDER[(i + (e.key === 'ArrowRight' ? 1 : THEME_ORDER.length - 1)) % THEME_ORDER.length];
      this.themes.setTheme(next);
      root.querySelector(`[data-theme="${next}"]`).focus();
    });
  }

  _renderTheme(s) {
    this.$('theme-switch').querySelectorAll('.theme-switch__opt').forEach((btn) => {
      const on = btn.dataset.theme === s.theme;
      btn.setAttribute('aria-checked', String(on));
      btn.tabIndex = on ? 0 : -1;
    });
  }

  /* ── Visualizer navigation ── */
  _buildVisualizerLists() {
    const list = this.$('vis-list');
    const mobile = this.$('mobile-nav');
    list.innerHTML = '';
    mobile.innerHTML = '';
    for (const v of VISUALIZERS) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vis-item';
      btn.dataset.vis = v.id;
      btn.append(icon(v.icon, 20));
      btn.insertAdjacentHTML('beforeend', `<span class="vis-item__text"><span class="vis-item__name">${v.name}</span><span class="vis-item__blurb">${v.blurb}</span></span>`);
      btn.addEventListener('click', () => this.store.set({ visualizer: v.id }));
      li.append(btn);
      list.append(li);

      const m = document.createElement('button');
      m.type = 'button';
      m.className = 'mobile-nav__item';
      m.dataset.vis = v.id;
      m.append(icon(v.icon, 20));
      m.insertAdjacentHTML('beforeend', `<span>${v.short}</span>`);
      m.addEventListener('click', () => this.store.set({ visualizer: v.id }));
      mobile.append(m);
    }
  }

  _renderVisualizer(s) {
    const v = getVisualizer(s.visualizer);
    this.$('current-vis').textContent = v.name;
    document.querySelectorAll('[data-vis]').forEach((el) => {
      const on = el.dataset.vis === v.id;
      el.classList.toggle('is-active', on);
      if (on) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
  }

  /* ── Status ── */
  _renderStatus(s) {
    this.app.dataset.status = s.status;
    const chip = this.$('status-chip');
    chip.dataset.status = s.status;
    chip.querySelector('.status-chip__text').textContent = STATUS_TEXT[s.status] || s.status;
    chip.title = s.status === Status.ERROR && s.error ? s.error : '';
  }

  /** Honest note about the active mode while its renderer is still being built. */
  _renderNote(s) {
    const note = this.$('stage-note');
    const text = this.$('stage-note-text');
    const v = getVisualizer(s.visualizer);
    if (s.renderError) {
      text.textContent = s.renderError;
      note.hidden = false;
      return;
    }
    if (s.status === Status.EMPTY || v.module) {
      note.hidden = true;
      return;
    }
    const theme = THEMES[s.theme].name;
    text.textContent = `${v.name} is still being built. Until it ships, the ${theme} environment reacts to your track.`;
    note.hidden = false;
  }

  /* ── Top bar actions ── */
  _bindTopbar() {
    const fs = this.$('btn-fullscreen');
    const supported = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
    if (!supported) {
      fs.disabled = true;
      fs.dataset.tip = 'Fullscreen is not available in this browser';
    }
    fs.addEventListener('click', () => this.toggleFullscreen());
    const sync = () => {
      const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
      setIcon(fs, on ? 'minimize' : 'maximize');
      fs.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
      this.app.classList.toggle('is-fullscreen', on);
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
  }

  toggleFullscreen() {
    const doc = document;
    const el = doc.documentElement;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
    } else {
      const req = el.requestFullscreen || el.webkitRequestFullscreen;
      if (!req) return;
      Promise.resolve(req.call(el)).catch(() => {
        /* user cancelled or not allowed; UI stays as is */
      });
    }
  }

  /* ── Panels ── */
  _bindPanels() {
    this.$('btn-settings').addEventListener('click', () => this.store.set({ settingsOpen: !this.store.get().settingsOpen, playlistOpen: false }));
    this.$('btn-close-settings').addEventListener('click', () => this.store.set({ settingsOpen: false }));
    this.$('scrim').addEventListener('click', () => this.store.set({ settingsOpen: false, playlistOpen: false }));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const s = this.store.get();
      if (s.playlistOpen || (s.settingsOpen && isOverlayLayout())) this.store.set({ playlistOpen: false, settingsOpen: isOverlayLayout() ? false : s.settingsOpen });
    });
  }

  _renderPanels(s) {
    this.app.classList.toggle('settings-open', s.settingsOpen);
    this.app.classList.toggle('playlist-open', s.playlistOpen);
    this.$('btn-settings').setAttribute('aria-expanded', String(s.settingsOpen));
    this.$('playlist').setAttribute('aria-hidden', String(!s.playlistOpen));
    const overlay = (s.settingsOpen && isOverlayLayout()) || s.playlistOpen;
    this.app.classList.toggle('has-scrim', overlay);
    this.$('settings-panel').inert = !s.settingsOpen;
    this.$('playlist').inert = !s.playlistOpen;
  }
}

/** Below 1180px the settings panel floats over the stage instead of docking. */
export function isOverlayLayout() {
  return window.matchMedia('(max-width: 1179px)').matches;
}
