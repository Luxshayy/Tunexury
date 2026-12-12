import { AudioAnalyzer } from './audio-analyzer.js';

/**
 * AudioEngine — the one and only Web Audio graph in TUNEXURY.
 *
 *   <audio> ──► MediaElementSource ──► Analyser ──┬──► Gain (volume/mute) ──► speakers
 *                (created ONCE)        (shared)   └──► MediaStreamDestination (recording tap, lazy)
 *
 * Design decisions
 *  - The AudioContext is created lazily on the first user gesture (play / upload click),
 *    respecting autoplay policies. It is never recreated when tracks, themes or
 *    visualizers change: tracks are swapped by changing <audio>.src.
 *  - The analyser sits BEFORE the volume gain, so visuals react to the music even
 *    when the user turns volume down or mutes.
 *  - The recording tap also sits before the gain: exported videos keep full-level
 *    audio regardless of the monitor volume. It is created only when requested.
 *  - All analysis buffers are allocated once and reused every frame.
 *  - One AudioAnalyzer (bands, spectrum, waveform, beats) runs once per frame via
 *    analyze(); every visualizer reads that same result object.
 */
export class AudioEngine {
  constructor(mediaElement) {
    this.el = mediaElement;
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.output = null;
    this.recordDestination = null;
    this.analyzer = null;
    this._analysisOptions = {};
    this.frequencyData = null; // Uint8Array, frequencyBinCount
    this.waveformData = null; // Uint8Array, fftSize
    this._volume = 1;
    this._muted = false;
    this._listeners = new Set();
  }

  get isReady() {
    return !!this.ctx;
  }

  get state() {
    return this.ctx ? this.ctx.state : 'uninitialized';
  }

  get sampleRate() {
    return this.ctx ? this.ctx.sampleRate : 44100;
  }

  /** Builds the graph once. Safe to call repeatedly. Must run inside a user gesture the first time. */
  ensureContext() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('This browser does not support the Web Audio API.');

    const ctx = new AC({ latencyHint: 'interactive' });
    const source = ctx.createMediaElementSource(this.el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    // Light native smoothing; the AudioAnalyzer applies user-configurable smoothing on top.
    analyser.smoothingTimeConstant = 0.5;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -12;

    const output = ctx.createGain();
    output.gain.value = this._muted ? 0 : this._volume;

    source.connect(analyser);
    analyser.connect(output);
    output.connect(ctx.destination);

    this.ctx = ctx;
    this.source = source;
    this.analyser = analyser;
    this.output = output;
    this.frequencyData = new Uint8Array(analyser.frequencyBinCount);
    this.waveformData = new Uint8Array(analyser.fftSize);
    this.waveformData.fill(128);
    this.analyzer = new AudioAnalyzer(analyser, ctx.sampleRate);
    this.analyzer.setOptions(this._analysisOptions);

    ctx.addEventListener('statechange', () => this._emit('statechange', ctx.state));
    this._emit('ready', ctx);
    return ctx;
  }

  /** Resume a suspended context (autoplay policy, tab backgrounding, iOS interruptions). */
  async resume() {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') await ctx.resume();
    return ctx.state;
  }

  setVolume(volume, muted) {
    this._volume = Math.min(1, Math.max(0, volume));
    this._muted = !!muted;
    if (!this.output) return;
    const target = this._muted ? 0 : this._volume * this._volume; // perceptual curve
    this.output.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  /** Sensitivity / smoothing / per-band gains for the shared analysis. */
  setAnalysisOptions(opts) {
    this._analysisOptions = { ...this._analysisOptions, ...opts };
    if (this.analyzer) this.analyzer.setOptions(this._analysisOptions);
  }

  /**
   * One shared analysis pass per frame. Returns null until the graph exists.
   * `active` = audio is actually playing; when false, values decay to rest.
   */
  analyze(dt, active) {
    return this.analyzer ? this.analyzer.update(dt, active) : null;
  }

  /** Latest analysis without running a new pass (for UI meters). */
  get analysis() {
    return this.analyzer ? this.analyzer.analysis : null;
  }

  /** Fills and returns the shared frequency buffer (0–255 per bin). */
  getFrequencyData() {
    if (this.analyser) this.analyser.getByteFrequencyData(this.frequencyData);
    return this.frequencyData;
  }

  /** Fills and returns the shared time-domain buffer (128 = silence). */
  getWaveformData() {
    if (this.analyser) this.analyser.getByteTimeDomainData(this.waveformData);
    return this.waveformData;
  }

  /** Overall RMS level 0..1 from the last waveform read. Call getWaveformData() first. */
  computeLevel() {
    const data = this.waveformData;
    if (!data) return 0;
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / data.length) * 2.2);
  }

  /**
   * Audio MediaStream for the recorder (Phase 5). Tapped from the analyser, so it
   * carries the same signal the visuals react to and is independent of volume.
   */
  getRecordingStream() {
    this.ensureContext();
    if (!this.recordDestination) {
      this.recordDestination = this.ctx.createMediaStreamDestination();
      this.analyser.connect(this.recordDestination);
    }
    return this.recordDestination.stream;
  }

  on(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit(type, detail) {
    for (const fn of this._listeners) fn(type, detail);
  }

  async dispose() {
    if (!this.ctx) return;
    try {
      this.source.disconnect();
      this.analyser.disconnect();
      this.output.disconnect();
      if (this.recordDestination) this.recordDestination.stream.getTracks().forEach((t) => t.stop());
      await this.ctx.close();
    } catch {
      /* closing during unload can throw; nothing to recover */
    }
    this.ctx = null;
  }
}
