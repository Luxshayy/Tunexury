/**
 * AudioAnalyzer — turns the engine's single AnalyserNode into the shared,
 * per-frame analysis every visualizer consumes. It runs exactly once per frame
 * (called by the VisualizationManager) and writes into one reusable object, so
 * there is never more than one analysis pass and no per-frame allocation.
 *
 * Output (`analysis`):
 *   level, bass, mid, treble   0..1, auto-gained, sensitivity-scaled, smoothed
 *   bassRaw, midRaw, trebleRaw 0..1 before smoothing (for transient-sensitive effects)
 *   spectrum   Float32Array(SPECTRUM_BANDS)  log-spaced 30 Hz – 16 kHz, smoothed 0..1
 *   peaks      Float32Array(SPECTRUM_BANDS)  falling peak-hold per band
 *   waveform   Float32Array(WAVEFORM_SIZE)   -1..1, zero-crossing triggered (stable scope)
 *   beat       true on the frame a bass onset is detected
 *   beatPulse  1 on a beat, decays to 0
 *   beatCount, bpm (0 until estimated), transient 0..1 (broadband spectral flux)
 *   frequencyData / timeData  raw analyser buffers (Uint8 / Float32)
 */
export const SPECTRUM_BANDS = 128;
export const WAVEFORM_SIZE = 512;

const BANDS = {
  bass: [20, 250],
  mid: [250, 4000],
  treble: [4000, 14000],
};

const MIN_DB = -90;
const MAX_DB = -12;
// Band energies are summed power expressed on the analyser's dB scale, 0 = MIN_DB, 1 = MAX_DB.
// Gates sit around -66 dB; MIN_RANGE stops faint content being inflated to full scale.
const BAND_GATE = { bass: 0.3, mid: 0.3, treble: 0.25 };
const MIN_RANGE = 0.3;
const FLOOR_HEADROOM = 0.08; // ≈ 6 dB: the narrowest window a band is normalised over
const ONSET_HISTORY = 48; // enough for the 120 ms look-back at 240 fps
const ONSET_WINDOW = 0.12; // seconds
const ONSET_MIN_RISE = 0.07; // ≈ 5.5 dB
// Byte value → linear power, precomputed once.
const POWER = new Float32Array(256);
for (let b = 0; b < 256; b++) POWER[b] = b === 0 ? 0 : Math.pow(10, (MIN_DB + (b / 255) * (MAX_DB - MIN_DB)) / 10);

export class AudioAnalyzer {
  constructor(analyserNode, sampleRate) {
    this.node = analyserNode;
    this.sampleRate = sampleRate;
    const bins = analyserNode.frequencyBinCount;
    this.bins = bins;
    this.binHz = sampleRate / analyserNode.fftSize;

    this.freq = new Uint8Array(bins);
    this.prevFreq = new Float32Array(bins);
    this.time = new Float32Array(analyserNode.fftSize);

    this.ranges = {};
    for (const [name, [lo, hi]] of Object.entries(BANDS)) {
      this.ranges[name] = [Math.max(1, Math.floor(lo / this.binHz)), Math.min(bins - 1, Math.ceil(hi / this.binHz))];
    }

    // Log-spaced spectrum bands: [startBin, endBin] fractional edges, plus tilt compensation.
    this.bandEdges = new Float32Array(SPECTRUM_BANDS + 1);
    const fLo = 30;
    const fHi = Math.min(16000, sampleRate / 2 - 1);
    for (let i = 0; i <= SPECTRUM_BANDS; i++) {
      const f = fLo * Math.pow(fHi / fLo, i / SPECTRUM_BANDS);
      this.bandEdges[i] = f / this.binHz;
    }
    this.tilt = new Float32Array(SPECTRUM_BANDS);
    for (let i = 0; i < SPECTRUM_BANDS; i++) this.tilt[i] = 1 + (i / SPECTRUM_BANDS) * 0.9;

    // Onset detector state (time-based, so it behaves the same at 30, 60 or 144 fps).
    this.onsetTimes = new Float32Array(ONSET_HISTORY);
    this.onsetEnergy = new Float32Array(ONSET_HISTORY);
    this.onsetIndex = 0;
    this.riseAvg = 0;
    this.lastBeatTime = -10;
    this.intervals = new Float32Array(12);
    this.intervalCount = 0;
    this.intervalIndex = 0;
    this.clock = 0;

    // Slow automatic gain per band so quiet and loud masters both drive visuals well.
    this.agc = { level: 0.2, bass: 0.6, mid: 0.5, treble: 0.4, transient: 0.05 };
    this.floor = { bass: 0, mid: 0, treble: 0 };
    this.warm = 0; // seconds of playback since the last pause / track start

    this.analysis = {
      level: 0, bass: 0, mid: 0, treble: 0,
      bassRaw: 0, midRaw: 0, trebleRaw: 0,
      spectrum: new Float32Array(SPECTRUM_BANDS),
      peaks: new Float32Array(SPECTRUM_BANDS),
      waveform: new Float32Array(WAVEFORM_SIZE),
      beat: false, beatPulse: 0, beatCount: 0, bpm: 0, transient: 0,
      frequencyData: this.freq,
      timeData: this.time,
    };

    this.options = { sensitivity: 1, smoothing: 0.55, bassGain: 1, midGain: 1, trebleGain: 1 };
  }

  setOptions(opts) {
    Object.assign(this.options, opts);
  }

  /** Runs one analysis pass. `active` is false while paused, letting everything decay to rest. */
  update(dt, active) {
    const a = this.analysis;
    const o = this.options;
    this.clock += dt;
    this.warm = active ? this.warm + dt : 0;
    a.beat = false;

    if (active) {
      this.node.getByteFrequencyData(this.freq);
      this.node.getFloatTimeDomainData(this.time);
    } else {
      this.freq.fill(0);
      this.time.fill(0);
    }

    // ── Smoothing coefficients (time-based so behaviour is frame-rate independent) ──
    const s = Math.min(0.95, Math.max(0, o.smoothing));
    const attack = 1 - Math.exp(-dt * (1 - s) * 45);
    const release = 1 - Math.exp(-dt * (1 - s) * 9);
    const follow = (current, target) => current + (target - current) * (target > current ? attack : release);

    // ── Level (RMS) ──
    let sum = 0;
    for (let i = 0; i < this.time.length; i++) sum += this.time[i] * this.time[i];
    const rms = Math.sqrt(sum / this.time.length);
    const level = this._gain('level', rms, dt) * o.sensitivity;
    a.level = follow(a.level, Math.min(1, level));

    // ── Bass / mid / treble ──
    const bassEnergy = this._bandEnergy(this.ranges.bass);
    a.bassRaw = Math.min(1, this._gain('bass', bassEnergy, dt) * o.sensitivity * o.bassGain);
    a.midRaw = Math.min(1, this._gain('mid', this._bandEnergy(this.ranges.mid), dt) * o.sensitivity * o.midGain);
    a.trebleRaw = Math.min(1, this._gain('treble', this._bandEnergy(this.ranges.treble), dt) * o.sensitivity * o.trebleGain);
    a.bass = follow(a.bass, a.bassRaw);
    a.mid = follow(a.mid, a.midRaw);
    a.treble = follow(a.treble, a.trebleRaw);

    // ── Log spectrum + peak hold ──
    const spectrumGain = o.sensitivity;
    const peakFall = dt * 0.5;
    for (let b = 0; b < SPECTRUM_BANDS; b++) {
      const v = Math.max(0, this._range(this.bandEdges[b], this.bandEdges[b + 1]) - 0.1) / 0.9 * this.tilt[b];
      const third = b / SPECTRUM_BANDS;
      const bandGain = third < 0.33 ? o.bassGain : third < 0.7 ? o.midGain : o.trebleGain;
      const target = Math.min(1, Math.pow(v, 1.6) * 1.35 * spectrumGain * bandGain);
      a.spectrum[b] = follow(a.spectrum[b], target);
      a.peaks[b] = Math.max(a.spectrum[b], a.peaks[b] - peakFall);
    }

    // ── Waveform: start at a rising zero crossing so the scope doesn't jitter sideways ──
    const t = this.time;
    const stride = Math.max(1, Math.floor(t.length / 2 / WAVEFORM_SIZE));
    let start = 0;
    const searchEnd = t.length - WAVEFORM_SIZE * stride - 1;
    for (let i = 1; i < searchEnd; i++) {
      if (t[i - 1] < 0 && t[i] >= 0) {
        start = i;
        break;
      }
    }
    const waveScale = Math.min(4, 0.6 / Math.max(0.05, this.agc.level)) * Math.min(1.6, o.sensitivity);
    for (let i = 0; i < WAVEFORM_SIZE; i++) {
      const target = Math.max(-1, Math.min(1, t[start + i * stride] * waveScale));
      a.waveform[i] += (target - a.waveform[i]) * Math.min(1, attack * 1.6);
    }

    // ── Broadband spectral flux → transient (per second, so frame rate doesn't matter) ──
    let flux = 0;
    for (let i = 1; i < this.bins; i++) {
      const v = this.freq[i] / 255;
      const d = v - this.prevFreq[i];
      if (d > 0) flux += d;
      this.prevFreq[i] = v;
    }
    flux = flux / this.bins / Math.max(dt, 1 / 240);
    a.transient = Math.min(1, this._gain('transient', flux, dt) * 0.6);

    this._detectBeat(bassEnergy, dt, active);
    a.beatPulse *= Math.exp(-dt * 5.5);
    if (a.beat) a.beatPulse = 1;
    return a;
  }

  /**
   * Bass onset detection. The feature is the rise of bass energy above its minimum
   * over the last 120 ms: a kick is a fast ~10–20 dB rise, while sustained bass or
   * slow swells barely move it. The window is measured in seconds, so detection is
   * frame-rate independent. The threshold adapts to the track's typical rise
   * (busy mixes need bigger jumps), with a 260 ms refractory period.
   * Inter-beat intervals give a median BPM estimate.
   */
  _detectBeat(energy, dt, active) {
    const a = this.analysis;
    if (!active) {
      this.onsetEnergy.fill(energy);
      this.riseAvg = 0;
      this.intervalCount = 0;
      a.bpm = 0;
      return;
    }
    let min = energy;
    for (let i = 0; i < ONSET_HISTORY; i++) {
      if (this.clock - this.onsetTimes[i] <= ONSET_WINDOW && this.onsetEnergy[i] < min) min = this.onsetEnergy[i];
    }
    const rise = energy - min;
    const sens = Math.max(0.5, Math.min(2, this.options.sensitivity));
    const threshold = Math.max(ONSET_MIN_RISE, this.riseAvg * 2.2) / sens;
    const since = this.clock - this.lastBeatTime;
    if (energy > BAND_GATE.bass && rise > threshold && since > 0.26) {
      a.beat = true;
      a.beatCount++;
      if (since < 1.6) {
        this.intervals[this.intervalIndex] = since;
        this.intervalIndex = (this.intervalIndex + 1) % this.intervals.length;
        this.intervalCount = Math.min(this.intervalCount + 1, this.intervals.length);
        a.bpm = this._estimateBpm();
      }
      this.lastBeatTime = this.clock;
    }
    this.riseAvg += (rise - this.riseAvg) * (1 - Math.exp(-dt / 2));
    this.onsetTimes[this.onsetIndex] = this.clock;
    this.onsetEnergy[this.onsetIndex] = energy;
    this.onsetIndex = (this.onsetIndex + 1) % ONSET_HISTORY;
  }

  _estimateBpm() {
    if (this.intervalCount < 4) return 0;
    const sorted = Array.from(this.intervals.subarray(0, this.intervalCount)).sort((x, y) => x - y);
    const median = sorted[sorted.length >> 1];
    let bpm = 60 / median;
    // Fold into one octave (78–156) so half/double-time readings don't flip between sections.
    while (bpm < 78) bpm *= 2;
    while (bpm > 156) bpm /= 2;
    return Math.round(bpm);
  }

  /**
   * Normalisation.
   *  level / transient: divide by a running peak (rises instantly, falls over ~6 s).
   *  bands (values on the analyser's dB scale, 1 unit = 78 dB):
   *   - ceiling: running peak, rises instantly, relaxes over ~6 s;
   *   - floor: tracks the band's recent low envelope (falls fast, rises over ~3 s),
   *     clamped between the absolute noise gate and ceiling − FLOOR_HEADROOM (≈6 dB).
   *  Real mixes sit within a few dB of their own peak, so the adaptive floor is what
   *  gives the visuals real dynamics. The headroom clamp keeps a sustained tone at full
   *  scale, and the gate keeps an empty band at 0 (bands stay independent).
   */
  _gain(key, value, dt) {
    const decay = Math.exp(-dt / 6);
    if (key === 'level' || key === 'transient') {
      this.agc[key] = Math.max(value, this.agc[key] * decay, key === 'transient' ? 0.01 : 0.04);
      return value / this.agc[key];
    }
    const gate = BAND_GATE[key];
    const peak = (this.agc[key] = Math.max(value, this.agc[key] * decay, gate + MIN_RANGE));
    let floor = this.floor[key];
    // Rises slowly in steady playback; settles fast in the first 2 s after a start, so a
    // song's opening isn't normalised against the silence before it (everything maxed out).
    const rise = this.warm < 2 ? 0.35 : 3;
    floor = value < floor ? floor + (value - floor) * (1 - Math.exp(-dt / 0.25)) : floor + (value - floor) * (1 - Math.exp(-dt / rise));
    this.floor[key] = floor;
    const effFloor = Math.min(Math.max(floor, gate), peak - FLOOR_HEADROOM);
    const norm = Math.max(0, value - effFloor) / (peak - effFloor);
    return Math.pow(Math.min(1, norm), 1.35);
  }

  /** Total power in a bin range, back on the analyser's 0..1 dB scale (tones count fully). */
  _bandEnergy([lo, hi]) {
    let sum = 0;
    for (let i = lo; i <= hi; i++) sum += POWER[this.freq[i]];
    if (sum <= 0) return 0;
    return Math.max(0, (10 * Math.log10(sum) - MIN_DB) / (MAX_DB - MIN_DB));
  }

  /** Average over fractional bin range, interpolating when the band is narrower than one bin. */
  _range(start, end) {
    const f = this.freq;
    if (end - start < 1) {
      const c = (start + end) / 2;
      const i = Math.floor(c);
      const frac = c - i;
      return ((f[i] || 0) * (1 - frac) + (f[i + 1] || 0) * frac) / 255;
    }
    const lo = Math.floor(start);
    const hi = Math.min(this.bins - 1, Math.ceil(end));
    let sum = 0;
    let max = 0;
    for (let i = lo; i < hi; i++) {
      sum += f[i];
      if (f[i] > max) max = f[i];
    }
    // Blend mean with max so narrow peaks in wide bands still register.
    return ((sum / Math.max(1, hi - lo)) * 0.5 + max * 0.5) / 255;
  }
}
