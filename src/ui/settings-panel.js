import { THEMES, THEME_ORDER } from '../themes/index.js';
import { DEFAULT_VISUAL, QUALITY_PRESETS, defaultPersisted } from '../core/settings-manager.js';
import { VISUALIZERS } from '../visualizers/registry.js';
import { hydrateIcons, icon } from '../utils/icons.js';

const SLIDERS = [
  { key: 'sensitivity', label: 'Sensitivity', min: 0.2, max: 2.5, step: 0.05, hint: 'How strongly the visuals respond to loudness.', fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'speed', label: 'Animation speed', min: 0.2, max: 2.5, step: 0.05, hint: 'Overall pace of motion.', fmt: (v) => `${v.toFixed(2)}×` },
  { key: 'density', label: 'Particle density', min: 0.25, max: 1.5, step: 0.05, hint: 'More particles look richer but cost performance.', fmt: (v) => `${Math.round(v * 100)}%` },
];

/** Right-hand studio panel: environment, palette, response, quality, presets. */
export class SettingsPanel {
  constructor({ root, store, themes, settings, notify, viz }) {
    this.root = root;
    this.store = store;
    this.themes = themes;
    this.settings = settings;
    this.notify = notify;
    this.viz = viz;
    this._render();
    this._bind();

    store.subscribe(['theme', 'palettes'], (s) => this._renderEnvironment(s), { immediate: true });
    store.subscribe(['visual'], (s) => this._renderVisual(s), { immediate: true });
    this._renderPresets();
    this._statsTimer = null;
    store.subscribe(['settingsOpen'], (s) => this._toggleStats(s.settingsOpen), { immediate: true });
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

      <section class="group" aria-labelledby="g-response">
        <h3 class="group__title" id="g-response">Response and motion</h3>
        ${SLIDERS.map((s) => `
          <div class="field">
            <div class="field__row">
              <label class="field__label" for="s-${s.key}">${s.label}</label>
              <output class="field__value" for="s-${s.key}" data-out="${s.key}"></output>
            </div>
            <input class="range" id="s-${s.key}" type="range" min="${s.min}" max="${s.max}" step="${s.step}" data-slider="${s.key}" aria-describedby="h-${s.key}" />
            <p class="field__hint" id="h-${s.key}">${s.hint}</p>
          </div>`).join('')}
      </section>

      <section class="group" aria-labelledby="g-quality">
        <div class="group__row">
          <h3 class="group__title" id="g-quality">Render quality</h3>
          <span class="fps" data-ref="fps" aria-live="off"></span>
        </div>
        <div class="segmented" role="radiogroup" aria-labelledby="g-quality" data-ref="quality">
          ${Object.entries(QUALITY_PRESETS).map(([id, q]) => `<button type="button" role="radio" data-quality="${id}" aria-checked="false">${q.label}</button>`).join('')}
        </div>
        <p class="field__hint">Performance renders at 1× pixel density with fewer particles. High quality uses up to 2×.</p>
      </section>

      <section class="group" aria-labelledby="g-presets">
        <h3 class="group__title" id="g-presets">Presets</h3>
        <form class="preset-form" data-ref="presetForm">
          <label class="sr-only" for="preset-name">Preset name</label>
          <input class="text-input" id="preset-name" name="name" type="text" maxlength="40" placeholder="Name this look" autocomplete="off" />
          <button class="btn btn--quiet" type="submit"><i data-icon="save" data-size="16"></i><span>Save preset</span></button>
        </form>
        <p class="field__hint">A preset stores the environment, palette, visualization and the settings above.</p>
        <ul class="preset-list" data-ref="presets" role="list"></ul>
        <button class="btn btn--quiet btn--block" type="button" data-ref="reset"><i data-icon="rotate-ccw" data-size="16"></i><span>Restore default settings</span></button>
      </section>`;
    hydrateIcons(this.root);
    this.r = {};
    this.root.querySelectorAll('[data-ref]').forEach((el) => (this.r[el.dataset.ref] = el));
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
      store.set({ visual: { ...DEFAULT_VISUAL }, palettes: d.palettes });
      this.notify.info('Settings restored to defaults. Your environment and presets were kept.');
    });
  }

  _renderEnvironment(s) {
    this.r.envs.querySelectorAll('[data-theme]').forEach((btn) => {
      const on = btn.dataset.theme === s.theme;
      btn.setAttribute('aria-checked', String(on));
    });
    const theme = THEMES[s.theme];
    const active = s.palettes[s.theme];
    this.r.palettes.innerHTML = theme.palettes.map((p) => `
      <button type="button" class="swatch" role="radio" data-palette="${p.id}" aria-checked="${p.id === active}" aria-label="${p.name} palette" data-tip="${p.name}">
        <span class="swatch__chip" style="background: linear-gradient(135deg, ${p.primary} 0 50%, ${p.secondary} 50% 100%)"></span>
        <span class="swatch__name">${p.name}</span>
      </button>`).join('');
  }

  _renderVisual(s) {
    for (const def of SLIDERS) {
      const input = this.root.querySelector(`[data-slider="${def.key}"]`);
      const value = s.visual[def.key];
      if (Number(input.value) !== value) input.value = String(value);
      input.style.setProperty('--fill', `${((value - def.min) / (def.max - def.min)) * 100}%`);
      input.setAttribute('aria-valuetext', def.fmt(value));
      this.root.querySelector(`[data-out="${def.key}"]`).textContent = def.fmt(value);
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

  /** FPS readout refreshes twice a second, only while the panel is open. */
  _toggleStats(open) {
    clearInterval(this._statsTimer);
    if (!open) return;
    const update = () => {
      const fps = this.viz.monitor.fps;
      this.r.fps.textContent = fps ? `${fps} fps` : '';
    };
    update();
    this._statsTimer = setInterval(update, 500);
  }
}
