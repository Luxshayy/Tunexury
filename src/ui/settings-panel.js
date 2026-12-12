import { THEMES, THEME_ORDER } from '../themes/index.js';
import { DEFAULT_VISUAL, QUALITY_PRESETS, defaultPersisted } from '../core/settings-manager.js';
import { VISUALIZERS, getVisualizer, defaultVisSettings } from '../visualizers/registry.js';
import { hydrateIcons, icon } from '../utils/icons.js';

const pct = (v) => `${Math.round(v * 100)}%`;

const AUDIO_SLIDERS = [
  { key: 'sensitivity', label: 'Sensitivity', min: 0.2, max: 2.5, step: 0.05, hint: 'How strongly every visual responds to the music.', fmt: pct },
  { key: 'smoothing', label: 'Smoothing', min: 0, max: 0.95, step: 0.05, hint: 'Higher values glide; lower values snap to every transient.', fmt: pct },
  { key: 'bassGain', label: 'Bass response', min: 0, max: 2, step: 0.05, fmt: pct },
  { key: 'midGain', label: 'Midrange response', min: 0, max: 2, step: 0.05, fmt: pct },
  { key: 'trebleGain', label: 'Treble response', min: 0, max: 2, step: 0.05, fmt: pct },
];

const MOTION_SLIDERS = [
  { key: 'speed', label: 'Animation speed', min: 0.2, max: 2.5, step: 0.05, hint: 'Overall pace of motion.', fmt: (v) => `${v.toFixed(2)}×` },
  { key: 'density', label: 'Particle density', min: 0.25, max: 1.5, step: 0.05, hint: 'Particles, bars and streaks. More looks richer but costs performance.', fmt: pct },
];

/** Right-hand studio panel: environment, mode controls, audio response, motion, quality, presets. */
export class SettingsPanel {
  constructor({ root, store, themes, settings, notify, viz, engine }) {
    this.root = root;
    this.store = store;
    this.themes = themes;
    this.settings = settings;
    this.notify = notify;
    this.viz = viz;
    this.engine = engine;
    this._render();
    this._bind();

    store.subscribe(['theme', 'palettes'], (s) => this._renderEnvironment(s), { immediate: true });
    store.subscribe(['visualizer'], (s) => this._renderModeControls(s), { immediate: true });
    store.subscribe(['vis'], (s) => this._syncModeControls(s));
    store.subscribe(['visual'], (s) => this._renderVisual(s), { immediate: true });
    this._renderPresets();
    this._timer = null;
    store.subscribe(['settingsOpen'], (s) => this._toggleLive(s.settingsOpen), { immediate: true });
  }

  _sliderHTML(s, prefix) {
    return `
      <div class="field">
        <div class="field__row">
          <label class="field__label" for="${prefix}-${s.key}">${s.label}</label>
          <output class="field__value" for="${prefix}-${s.key}" data-out="${prefix}:${s.key}"></output>
        </div>
        <input class="range" id="${prefix}-${s.key}" type="range" min="${s.min}" max="${s.max}" step="${s.step}" data-${prefix}="${s.key}" ${s.hint ? `aria-describedby="h-${prefix}-${s.key}"` : ''} />
        ${s.hint ? `<p class="field__hint" id="h-${prefix}-${s.key}">${s.hint}</p>` : ''}
      </div>`;
  }

  _render() {
    this.root.innerHTML = `
      <section class="group" aria-labelledby="g-env">
        <h3 class="group__title" id="g-env">Environment</h3>
        <div class="env-list" role="radiogroup" aria-label="Visual environment" data-ref="envs">
          ${THEME_ORDER.map((id) => {
            const t = THEMES[id];
            return `<button type="button" class="env-card" role="radio" data-theme="${id}" aria-checked="false">
              <span class="env-card__preview env-card__preview--${id}" aria-hidden="true"></span>
              <span class="env-card__text"><span class="env-card__name">${t.name}</span><span class="env-card__desc">${t.description}</span></span>
            </button>`;
          }).join('')}
        </div>
        <div class="field">
          <span class="field__label" id="palette-label">Colour palette</span>
          <div class="palette-list" role="radiogroup" aria-labelledby="palette-label" data-ref="palettes"></div>
        </div>
      </section>

      <section class="group" aria-labelledby="g-mode">
        <h3 class="group__title" id="g-mode" data-ref="modeTitle"></h3>
        <div data-ref="mode"></div>
      </section>

      <section class="group" aria-labelledby="g-audio">
        <h3 class="group__title" id="g-audio">Audio response</h3>
        <div class="meters" data-ref="meters" aria-hidden="true">
          ${['bass', 'mid', 'treble'].map((b) => `<div class="meter"><span class="meter__label">${{ bass: 'Bass', mid: 'Mid', treble: 'Treble' }[b]}</span><span class="meter__track"><span class="meter__fill" data-meter="${b}"></span></span></div>`).join('')}
          <div class="meter meter--beat"><span class="beat-dot" data-ref="beat"></span><span class="meter__label" data-ref="bpm">Beat</span></div>
        </div>
        ${AUDIO_SLIDERS.map((s) => this._sliderHTML(s, 'slider')).join('')}
      </section>

      <section class="group" aria-labelledby="g-motion">
        <h3 class="group__title" id="g-motion">Motion</h3>
        ${MOTION_SLIDERS.map((s) => this._sliderHTML(s, 'slider')).join('')}
      </section>

      <section class="group" aria-labelledby="g-quality">
        <div class="group__row">
          <h3 class="group__title" id="g-quality">Render quality</h3>
          <span class="fps" data-ref="fps" aria-live="off"></span>
        </div>
        <div class="segmented" role="radiogroup" aria-labelledby="g-quality" data-ref="quality">
          ${Object.entries(QUALITY_PRESETS).map(([id, q]) => `<button type="button" role="radio" data-quality="${id}" aria-checked="false">${q.label}</button>`).join('')}
        </div>
        <p class="field__hint">Performance renders at 1× pixel density with fewer particles and no trails. High quality uses up to 2×.</p>
      </section>

      <section class="group" aria-labelledby="g-presets">
        <h3 class="group__title" id="g-presets">Presets</h3>
        <form class="preset-form" data-ref="presetForm">
          <label class="sr-only" for="preset-name">Preset name</label>
          <input class="text-input" id="preset-name" name="name" type="text" maxlength="40" placeholder="Name this look" autocomplete="off" />
          <button class="btn btn--quiet" type="submit"><i data-icon="save" data-size="16"></i><span>Save preset</span></button>
        </form>
        <p class="field__hint">A preset stores the environment, palette, visualization and every setting in this panel.</p>
        <ul class="preset-list" data-ref="presets" role="list"></ul>
        <button class="btn btn--quiet btn--block" type="button" data-ref="reset"><i data-icon="rotate-ccw" data-size="16"></i><span>Restore default settings</span></button>
      </section>`;
    hydrateIcons(this.root);
    this.r = {};
    this.root.querySelectorAll('[data-ref]').forEach((el) => (this.r[el.dataset.ref] = el));
    this.meterFills = {};
    this.root.querySelectorAll('[data-meter]').forEach((el) => (this.meterFills[el.dataset.meter] = el));
  }

  _bind() {
    const { r, store } = this;
    r.envs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-theme]');
      if (btn) this.themes.setTheme(btn.dataset.theme);
    });
    r.palettes.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-palette]');
      if (btn) this.themes.setPalette(btn.dataset.palette);
    });
    this.root.querySelectorAll('[data-slider]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.slider;
        store.set({ visual: { ...store.get().visual, [key]: Number(input.value) } });
      });
    });
    r.quality.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-quality]');
      if (btn) store.set({ visual: { ...store.get().visual, quality: btn.dataset.quality } });
    });

    // Per-mode controls (event delegation; the markup is rebuilt when the mode changes).
    const setMode = (key, value) => {
      const s = store.get();
      store.set({ vis: { ...s.vis, [s.visualizer]: { ...s.vis[s.visualizer], [key]: value } } });
    };
    r.mode.addEventListener('click', (e) => {
      const choice = e.target.closest('[data-choice]');
      if (choice) return setMode(choice.dataset.key, choice.dataset.choice);
      const toggle = e.target.closest('[data-toggle]');
      if (toggle) setMode(toggle.dataset.toggle, toggle.getAttribute('aria-checked') !== 'true');
    });
    r.mode.addEventListener('input', (e) => {
      const input = e.target.closest('[data-mode-range]');
      if (input) setMode(input.dataset.modeRange, Number(input.value));
    });
    r.mode.addEventListener('keydown', (e) => {
      const group = e.target.closest('[role="radiogroup"]');
      if (!group || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const opts = [...group.querySelectorAll('[data-choice]')];
      const i = opts.indexOf(document.activeElement);
      const next = opts[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length];
      next.focus();
      next.click();
    });

    r.presetForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = r.presetForm.elements.name;
      try {
        const { preset, replaced } = this.settings.savePreset(input.value, store.get());
        this.notify.success(replaced ? `Preset "${preset.name}" updated.` : `Preset "${preset.name}" saved.`);
        input.value = '';
        this._renderPresets();
      } catch (err) {
        this.notify.error(err.message);
        input.focus();
      }
    });
    r.presets.addEventListener('click', (e) => {
      const row = e.target.closest('[data-preset]');
      if (!row) return;
      const preset = this.settings.listPresets().find((p) => p.id === row.dataset.preset);
      if (!preset) return;
      if (e.target.closest('[data-delete]')) {
        this.settings.deletePreset(preset.id);
        this.notify.info(`Preset "${preset.name}" deleted.`);
        this._renderPresets();
      } else {
        store.set(this.settings.presetToPatch(preset, store.get()));
        this.notify.success(`Preset "${preset.name}" applied.`);
      }
    });
    r.reset.addEventListener('click', () => {
      const d = defaultPersisted();
      store.set({ visual: { ...DEFAULT_VISUAL }, palettes: d.palettes, vis: defaultVisSettings() });
      this.notify.info('Settings restored to defaults. Your environment and presets were kept.');
    });
  }

  /* ── Environment ── */
  _renderEnvironment(s) {
    this.r.envs.querySelectorAll('[data-theme]').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.theme === s.theme));
    });
    const theme = THEMES[s.theme];
    const active = s.palettes[s.theme];
    this.r.palettes.innerHTML = theme.palettes.map((p) => `
      <button type="button" class="swatch" role="radio" data-palette="${p.id}" aria-checked="${p.id === active}" aria-label="${p.name} palette" data-tip="${p.name}">
        <span class="swatch__chip" style="background: linear-gradient(135deg, ${p.primary} 0 50%, ${p.secondary} 50% 100%)"></span>
        <span class="swatch__name">${p.name}</span>
      </button>`).join('');
  }

  /* ── Per-mode controls, generated from the registry schema ── */
  _renderModeControls(s) {
    const def = getVisualizer(s.visualizer);
    this.r.modeTitle.textContent = def.name;
    this.r.mode.innerHTML = def.controls.map((c) => {
      const id = `mode-${def.id}-${c.key}`;
      if (c.type === 'choice') {
        return `<div class="field">
          <span class="field__label" id="${id}">${c.label}</span>
          <div class="chips" role="radiogroup" aria-labelledby="${id}">
            ${c.options.map(([value, label]) => `<button type="button" role="radio" class="chip" data-key="${c.key}" data-choice="${value}" aria-checked="false">${label}</button>`).join('')}
          </div>
        </div>`;
      }
      if (c.type === 'toggle') {
        return `<div class="field field--switch">
          <span class="field__text"><span class="field__label" id="${id}">${c.label}</span>${c.hint ? `<span class="field__hint">${c.hint}</span>` : ''}</span>
          <button type="button" class="switch" role="switch" aria-labelledby="${id}" data-toggle="${c.key}" aria-checked="false"><span class="switch__knob"></span></button>
        </div>`;
      }
      return `<div class="field">
        <div class="field__row">
          <label class="field__label" for="${id}">${c.label}</label>
          <output class="field__value" for="${id}" data-mode-out="${c.key}"></output>
        </div>
        <input class="range" id="${id}" type="range" min="${c.min}" max="${c.max}" step="${c.step}" data-mode-range="${c.key}" />
        ${c.hint ? `<p class="field__hint">${c.hint}</p>` : ''}
      </div>`;
    }).join('');
    this._syncModeControls(s);
  }

  _syncModeControls(s) {
    const def = getVisualizer(s.visualizer);
    const values = s.vis[def.id];
    for (const c of def.controls) {
      const v = values[c.key];
      if (c.type === 'choice') {
        this.r.mode.querySelectorAll(`[data-key="${c.key}"]`).forEach((b) => {
          const on = b.dataset.choice === v;
          b.setAttribute('aria-checked', String(on));
          b.tabIndex = on ? 0 : -1;
        });
      } else if (c.type === 'toggle') {
        this.r.mode.querySelector(`[data-toggle="${c.key}"]`)?.setAttribute('aria-checked', String(v));
      } else {
        const input = this.r.mode.querySelector(`[data-mode-range="${c.key}"]`);
        if (!input) continue;
        if (Number(input.value) !== v) input.value = String(v);
        input.style.setProperty('--fill', `${((v - c.min) / (c.max - c.min)) * 100}%`);
        const text = c.fmt ? c.fmt(v) : String(v);
        input.setAttribute('aria-valuetext', text);
        this.r.mode.querySelector(`[data-mode-out="${c.key}"]`).textContent = text;
      }
    }
  }

  /* ── Shared sliders + quality ── */
  _renderVisual(s) {
    for (const def of [...AUDIO_SLIDERS, ...MOTION_SLIDERS]) {
      const input = this.root.querySelector(`[data-slider="${def.key}"]`);
      const value = s.visual[def.key];
      if (Number(input.value) !== value) input.value = String(value);
      input.style.setProperty('--fill', `${((value - def.min) / (def.max - def.min)) * 100}%`);
      input.setAttribute('aria-valuetext', def.fmt(value));
      this.root.querySelector(`[data-out="slider:${def.key}"]`).textContent = def.fmt(value);
    }
    this.r.quality.querySelectorAll('[data-quality]').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.quality === s.visual.quality));
    });
  }

  _renderPresets() {
    const presets = this.settings.listPresets();
    const list = this.r.presets;
    list.innerHTML = '';
    if (!presets.length) {
      list.innerHTML = '<li class="preset-list__empty">No saved presets yet.</li>';
      return;
    }
    for (const p of presets) {
      const li = document.createElement('li');
      li.className = 'preset';
      li.dataset.preset = p.id;
      const vis = VISUALIZERS.find((v) => v.id === p.visualizer);
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'preset__apply';
      apply.setAttribute('aria-label', `Apply preset ${p.name}`);
      apply.innerHTML = '<span class="preset__name"></span><span class="preset__meta"></span>';
      apply.firstChild.textContent = p.name;
      apply.lastChild.textContent = `${THEMES[p.theme]?.name ?? p.theme}, ${vis ? vis.short : ''}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn icon-btn--sm';
      del.dataset.delete = '';
      del.setAttribute('aria-label', `Delete preset ${p.name}`);
      del.append(icon('trash', 15));
      li.append(apply, del);
      list.append(li);
    }
  }

  /** Live meters (~20 Hz) and FPS (2 Hz), only while the panel is open. */
  _toggleLive(open) {
    clearInterval(this._timer);
    if (!open) return;
    let ticks = 0;
    let lastBeats = -1;
    const update = () => {
      const a = this.engine.analysis;
      for (const b of ['bass', 'mid', 'treble']) {
        this.meterFills[b].style.transform = `scaleX(${a ? a[b].toFixed(3) : 0})`;
      }
      if (a) {
        if (a.beatCount !== lastBeats) {
          lastBeats = a.beatCount;
          this.r.beat.classList.remove('is-hit');
          void this.r.beat.offsetWidth; // restart the CSS animation
          if (a.beatCount) this.r.beat.classList.add('is-hit');
        }
        this.r.bpm.textContent = a.bpm ? `${a.bpm} BPM` : 'Beat';
      }
      if (ticks++ % 10 === 0) {
        const fps = this.viz.monitor.fps;
        this.r.fps.textContent = fps ? `${fps} fps` : '';
      }
    };
    update();
    this._timer = setInterval(update, 50);
  }
}
