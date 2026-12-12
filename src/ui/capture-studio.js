import { RecordingState } from '../core/store.js';
import { RESOLUTIONS, ASPECTS, FRAME_RATES, outputSize } from '../core/capture-recorder.js';
import { icon, setIcon, hydrateIcons } from '../utils/icons.js';
import { formatTime } from '../utils/format-time.js';

const formatBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const clock = (ms) => formatTime(ms / 1000);

/**
 * Capture Studio UI:
 *  - topbar Record button (shows live state + timer while recording)
 *  - capture panel: resolution, aspect, frame rate, format, start
 *  - recording HUD on the stage: status, timer, pause/resume, stop (always reachable)
 *  - result dialog: preview player, file details, download, record again, discard
 */
export class CaptureStudio {
  constructor({ store, recorder, notify, settings }) {
    this.store = store;
    this.recorder = recorder;
    this.notify = notify;
    this.settings = settings;
    this.app = document.getElementById('app');
    this.button = document.getElementById('btn-capture');
    this._build();
    this._bind();

    store.subscribe(['recording'], (s, prev) => this._onRecordingState(s.recording, prev.recording), { immediate: true });
    store.subscribe(['captureOpen'], (s) => this._renderOpen(s.captureOpen), { immediate: true });
    store.subscribe(['capture'], (s) => this._renderOptions(s.capture), { immediate: true });
    store.subscribe(['track'], () => this._renderBlocker());
    recorder.onResult((result) => this._renderResult(result));
  }

  /* ───────────── DOM ───────────── */

  _build() {
    const { formats, supported } = this.recorder.support;
    const chipGroup = (key, label, options) => `
      <div class="field">
        <span class="field__label" id="cap-${key}-label">${label}</span>
        <div class="chips" role="radiogroup" aria-labelledby="cap-${key}-label" data-cap="${key}">
          ${options.map(([value, text, hint]) => `<button type="button" role="radio" class="chip" data-value="${value}" aria-checked="false">${text}${hint ? ` <span class="chip__hint">${hint}</span>` : ''}</button>`).join('')}
        </div>
      </div>`;

    const panel = document.createElement('section');
    panel.className = 'capture';
    panel.id = 'capture-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'capture-title');
    panel.tabIndex = -1;
    panel.innerHTML = `
      <div class="capture__head">
        <h2 class="capture__title" id="capture-title">Capture Studio</h2>
        <button class="icon-btn icon-btn--sm" type="button" data-act="close" aria-label="Close Capture Studio"><i data-icon="x"></i></button>
      </div>
      <p class="capture__lede">Records the stage with the song's audio. The frame on the stage is exactly what gets saved. You can keep switching visualizations, themes and settings while recording.</p>
      <div class="capture__options" data-ref="options">
        ${chipGroup('resolution', 'Resolution', RESOLUTIONS.map((r) => [r.id, r.label]))}
        ${chipGroup('aspect', 'Aspect ratio', ASPECTS.map((a) => [a.id, a.label, a.hint]))}
        ${chipGroup('fps', 'Frame rate', FRAME_RATES.map((f) => [String(f), `${f} fps`]))}
        ${formats.length > 1 ? chipGroup('format', 'Format', formats.map((f) => [f.id, f.label])) : ''}
      </div>
      <p class="capture__summary" data-ref="summary" aria-live="polite"></p>
      <p class="capture__blocker" data-ref="blocker" role="note" hidden></p>
      <div class="capture__actions" data-ref="idleActions">
        <button class="btn btn--record btn--block" type="button" data-act="start"><i data-icon="record"></i><span>Start recording</span></button>
      </div>
      <div class="capture__live" data-ref="liveActions" hidden>
        <p class="capture__live-status"><span class="rec-dot" aria-hidden="true"></span><span data-ref="liveLabel">Recording</span> <span class="capture__time" data-ref="liveTime">0:00</span></p>
        <div class="capture__live-buttons">
          <button class="btn btn--quiet" type="button" data-act="pause"${this.recorder.canPause ? '' : ' hidden'}><i data-icon="pause" data-size="16"></i><span>Pause</span></button>
          <button class="btn btn--quiet btn--stop" type="button" data-act="stop"><i data-icon="stop" data-size="16"></i><span>Stop and preview</span></button>
        </div>
      </div>
      ${supported ? '' : `<p class="capture__unsupported" role="alert">${this.recorder.support.message}</p>`}`;
    this.app.append(panel);
    this.panel = panel;

    const hud = document.createElement('div');
    hud.className = 'rec-hud';
    hud.id = 'rec-hud';
    hud.setAttribute('role', 'group');
    hud.setAttribute('aria-label', 'Recording controls');
    hud.hidden = true;
    hud.innerHTML = `
      <span class="rec-hud__state"><span class="rec-dot" aria-hidden="true"></span><span data-ref="hudLabel">REC</span></span>
      <span class="rec-hud__time" data-ref="hudTime" aria-live="off">0:00</span>
      <span class="rec-hud__meta" data-ref="hudMeta"></span>
      <button class="icon-btn icon-btn--sm" type="button" data-act="pause" aria-label="Pause recording" data-tip="Pause recording"${this.recorder.canPause ? '' : ' hidden'}><i data-icon="pause" data-size="16"></i></button>
      <button class="icon-btn icon-btn--sm rec-hud__stop" type="button" data-act="stop" aria-label="Stop recording and preview" data-tip="Stop and preview (R)"><i data-icon="stop" data-size="16"></i></button>`;
    document.getElementById('stage').append(hud);
    this.hud = hud;

    const dialog = document.createElement('dialog');
    dialog.className = 'capture-result';
    dialog.id = 'capture-result';
    dialog.setAttribute('aria-labelledby', 'capture-result-title');
    dialog.innerHTML = `
      <div class="capture-result__head">
        <h2 class="capture-result__title" id="capture-result-title">Your recording</h2>
        <button class="icon-btn icon-btn--sm" type="button" data-act="close-result" aria-label="Close preview"><i data-icon="x"></i></button>
      </div>
      <div class="capture-result__media"><video data-ref="video" controls playsinline preload="metadata"></video></div>
      <p class="capture-result__meta" data-ref="meta"></p>
      <div class="capture-result__actions">
        <a class="btn btn--primary" data-ref="download" download><i data-icon="download"></i><span>Download video</span></a>
        <button class="btn btn--quiet" type="button" data-act="again"><i data-icon="record" data-size="16"></i><span>Record again</span></button>
        <button class="btn btn--quiet btn--danger" type="button" data-act="discard"><i data-icon="trash" data-size="16"></i><span>Discard</span></button>
      </div>
      <p class="field__hint capture-result__hint">The file stays on this device until you download it. Discarding or starting a new recording frees it.</p>`;
    this.app.append(dialog);
    this.dialog = dialog;

    hydrateIcons(panel);
    hydrateIcons(hud);
    hydrateIcons(dialog);
    const ref = (root, name) => root.querySelector(`[data-ref="${name}"]`);
    this.r = {
      summary: ref(panel, 'summary'), blocker: ref(panel, 'blocker'), idle: ref(panel, 'idleActions'), live: ref(panel, 'liveActions'),
      liveLabel: ref(panel, 'liveLabel'), liveTime: ref(panel, 'liveTime'), options: ref(panel, 'options'),
      hudLabel: ref(hud, 'hudLabel'), hudTime: ref(hud, 'hudTime'), hudMeta: ref(hud, 'hudMeta'),
      video: ref(dialog, 'video'), meta: ref(dialog, 'meta'), download: ref(dialog, 'download'),
      start: panel.querySelector('[data-act="start"]'),
    };
  }

  _bind() {
    this.button.addEventListener('click', () => {
      const rec = this.store.get().recording;
      if (rec === RecordingState.IDLE) this.store.set({ captureOpen: !this.store.get().captureOpen, settingsOpen: this.store.get().settingsOpen, playlistOpen: false });
      else this.store.set({ captureOpen: true });
    });

    const act = (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const a = el.dataset.act;
      if (a === 'close') this.store.set({ captureOpen: false });
      else if (a === 'start') this.start();
      else if (a === 'pause') this.togglePause();
      else if (a === 'stop') this.recorder.stop();
      else if (a === 'close-result') this.dialog.close();
      else if (a === 'again') {
        this.dialog.close();
        this.recorder.discard();
        this.store.set({ captureOpen: true });
      } else if (a === 'discard') {
        this.recorder.discard();
        this.notify.info('Recording discarded.');
      }
    };
    this.panel.addEventListener('click', act);
    this.hud.addEventListener('click', act);
    this.dialog.addEventListener('click', act);
    this.dialog.addEventListener('close', () => {
      this.r.video.pause();
      this.button.focus({ preventScroll: true });
    });

    // Option chips (radiogroups with arrow-key support).
    this.r.options.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip || this.store.get().recording !== RecordingState.IDLE) return;
      this._setOption(chip.closest('[data-cap]').dataset.cap, chip.dataset.value);
    });
    this.r.options.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      const group = e.target.closest('[data-cap]');
      if (!group) return;
      e.preventDefault();
      const chips = [...group.querySelectorAll('.chip')];
      const i = chips.indexOf(e.target.closest('.chip'));
      const next = chips[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + chips.length) % chips.length];
      next.focus();
      next.click();
    });

    document.getElementById('scrim').addEventListener('click', () => this.store.set({ captureOpen: false }));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.store.get().captureOpen && !this.dialog.open) this.store.set({ captureOpen: false });
    });

    this.r.download.addEventListener('click', () => {
      const res = this.recorder.result;
      if (res) this.notify.success(`Saving ${res.filename}`);
    });
  }

  _setOption(key, value) {
    const capture = { ...this.store.get().capture, [key]: key === 'fps' ? Number(value) : value };
    this.store.set({ capture });
  }

  /* ───────────── Actions ───────────── */

  start() {
    const blocked = this.recorder.blocker();
    if (blocked) {
      this._renderBlocker();
      this.notify.error(blocked);
      return;
    }
    this.recorder.start(this.store.get().capture);
  }

  togglePause() {
    const rec = this.store.get().recording;
    if (rec === RecordingState.RECORDING) this.recorder.pause();
    else if (rec === RecordingState.PAUSED) this.recorder.resume();
  }

  /** Keyboard shortcut R: start with the current options, or stop and preview. */
  toggle() {
    const rec = this.store.get().recording;
    if (rec === RecordingState.IDLE) this.start();
    else if (rec !== RecordingState.EXPORTING) this.recorder.stop();
  }

  /* ───────────── Rendering ───────────── */

  _renderOpen(open) {
    this.panel.classList.toggle('is-open', open);
    this.panel.inert = !open;
    this.app.classList.toggle('capture-open', open);
    this.button.setAttribute('aria-expanded', String(open));
    if (open) {
      this._renderBlocker();
      requestAnimationFrame(() => (this.panel.querySelector('[aria-checked="true"]') || this.panel).focus({ preventScroll: true }));
    }
  }

  _renderOptions(capture) {
    const format = this.recorder.resolveFormat(capture.format);
    for (const group of this.panel.querySelectorAll('[data-cap]')) {
      const key = group.dataset.cap;
      const current = key === 'format' ? format?.id : String(capture[key]);
      for (const chip of group.querySelectorAll('.chip')) {
        const on = chip.dataset.value === current;
        chip.setAttribute('aria-checked', String(on));
        chip.tabIndex = on ? 0 : -1;
      }
    }
    const { width, height } = outputSize(capture.resolution, capture.aspect);
    this.r.summary.textContent = `${width} × ${height} pixels, ${capture.fps} fps${format ? `, ${format.label}` : ''}`;
  }

  _renderBlocker() {
    const reason = this.store.get().recording === RecordingState.IDLE ? this.recorder.blocker() : null;
    this.r.blocker.hidden = !reason;
    this.r.blocker.textContent = reason || '';
    this.r.start.disabled = !!reason;
    this.button.dataset.tip = reason && this.recorder.support.supported ? 'Capture Studio: load a song to record' : 'Capture Studio (R to record)';
  }

  _onRecordingState(state, prev) {
    const live = state === RecordingState.RECORDING || state === RecordingState.PAUSED;
    const busy = live || state === RecordingState.EXPORTING;
    this.app.dataset.recording = state;
    document.documentElement.classList.toggle('is-recording', busy); // moves toasts clear of the HUD
    this.hud.hidden = !busy;
    this.r.idle.hidden = busy;
    this.r.live.hidden = !busy;
    this.r.options.classList.toggle('is-locked', busy);
    this.r.options.querySelectorAll('.chip').forEach((c) => (c.disabled = busy));

    const paused = state === RecordingState.PAUSED;
    const exporting = state === RecordingState.EXPORTING;
    const label = exporting ? 'Finishing video…' : paused ? 'Paused' : 'Recording';
    this.r.liveLabel.textContent = label;
    this.r.hudLabel.textContent = exporting ? 'SAVING' : paused ? 'PAUSED' : 'REC';
    this.hud.dataset.state = state;
    for (const btn of [this.hud, this.panel].map((root) => root.querySelector('[data-act="pause"]'))) {
      if (!btn) continue;
      btn.disabled = exporting;
      setIcon(btn, paused ? 'play' : 'pause', 16);
      const text = paused ? 'Resume' : 'Pause';
      btn.setAttribute('aria-label', `${text} recording`);
      btn.dataset.tip = `${text} recording`;
      const span = btn.querySelector('span');
      if (span) span.textContent = text;
    }
    for (const btn of [this.hud, this.panel].map((root) => root.querySelector('[data-act="stop"]'))) btn.disabled = exporting;

    const size = this.recorder._session?.size;
    if (size) this.r.hudMeta.textContent = `${size.width}×${size.height}`;

    // Topbar button: icon + text state, never colour alone.
    this.button.classList.toggle('is-recording', live);
    this.button.setAttribute('aria-label', live ? `Recording ${paused ? 'paused' : 'in progress'}. Open Capture Studio` : 'Open Capture Studio');
    this.button.setAttribute('aria-pressed', String(live));

    clearInterval(this._timer);
    if (busy) {
      const tick = () => {
        const t = clock(this.recorder.elapsed);
        this.r.hudTime.textContent = t;
        this.r.liveTime.textContent = t;
      };
      tick();
      this._timer = setInterval(tick, 250);
    }

    if (state === RecordingState.RECORDING && prev === RecordingState.IDLE) {
      const touch = matchMedia('(pointer: coarse)').matches;
      this.notify.info(touch ? 'Recording started. Switch visuals freely; tap Stop to finish.' : 'Recording started. Switch visuals freely; press R or Stop to finish.');
      // Give the stage back: the recording HUD carries pause and stop at every screen size.
      this.store.set({ captureOpen: false });
    }
    this._renderBlocker();
  }

  _renderResult(result) {
    if (!result) {
      this.r.video.removeAttribute('src');
      this.r.video.load();
      if (this.dialog.open) this.dialog.close();
      return;
    }
    this.store.set({ captureOpen: false });
    this.r.video.src = result.url;
    this.r.video.style.aspectRatio = `${result.width} / ${result.height}`;
    this.r.download.href = result.url;
    this.r.download.download = result.filename;
    this.r.meta.textContent = `${clock(result.durationMs)} long, ${result.width} × ${result.height}, ${result.fps} fps, ${result.format.label}, ${formatBytes(result.size)}`;
    if (!this.dialog.open) this.dialog.showModal();
    this.r.download.focus();
    this.notify.success('Recording ready to preview and download.');
  }
}
