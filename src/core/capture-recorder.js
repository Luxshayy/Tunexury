import { RecordingState } from './store.js';
import { fixWebmDuration } from '../utils/webm-duration.js';
import { fixMp4Duration } from '../utils/mp4-duration.js';

/**
 * CaptureRecorder records the studio as a video with synchronized audio.
 *
 *   WebGL canvas ── captureStream(fps) ──► video track ─┐
 *                                                      ├─► MediaStream ─► MediaRecorder ─► Blob
 *   shared AudioEngine tap (pre-volume) ─► audio track ┘
 *
 *  - There is no second playback pipeline. The audio comes from the engine's
 *    MediaStreamDestination, which is fed by the same analyser the visuals read. It sits
 *    before the volume control, so muting or lowering the volume never silences a recording.
 *  - While recording, the renderer draws at the exact export size and aspect, and the
 *    stage letterboxes the canvas, so what you see in the frame is what gets recorded.
 *    Nothing is stretched or cropped afterwards.
 *  - Both tracks come from live sources on the same clock and MediaRecorder timestamps
 *    them as they arrive, so audio and video stay in sync, including across pauses.
 */

export const RESOLUTIONS = [
  { id: '720', label: '720p', short: 720 },
  { id: '1080', label: '1080p', short: 1080 },
];

export const ASPECTS = [
  { id: '16:9', label: 'Landscape', hint: '16:9', w: 16, h: 9 },
  { id: '1:1', label: 'Square', hint: '1:1', w: 1, h: 1 },
  { id: '9:16', label: 'Vertical', hint: '9:16', w: 9, h: 16 },
];

export const FRAME_RATES = [24, 30, 60];

const FORMAT_CANDIDATES = [
  {
    id: 'mp4',
    label: 'MP4',
    ext: 'mp4',
    types: ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'],
  },
  {
    id: 'webm',
    label: 'WebM',
    ext: 'webm',
    // VP9 first. Measured on Chromium/Windows: VP9 keeps ~28 fps at 1080p, while VP8 (software)
    // fell to ~7 fps next to the WebGL rendering. Trade-off: starting a VP9 recorder stalls the
    // shared audio output for ~0.3–0.6 s once, at the start of each take (see README).
    types: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=h264,opus', 'video/webm'],
  },
];

export const DEFAULT_CAPTURE = Object.freeze({ resolution: '1080', aspect: '16:9', fps: 30, format: 'auto' });

/** Output pixel size for a resolution + aspect. The short side matches the resolution. */
export function outputSize(resolution, aspect) {
  const r = RESOLUTIONS.find((x) => x.id === resolution) || RESOLUTIONS[1];
  const a = ASPECTS.find((x) => x.id === aspect) || ASPECTS[0];
  const even = (n) => Math.round(n / 2) * 2; // encoders want even dimensions
  return a.w >= a.h
    ? { width: even((r.short * a.w) / a.h), height: r.short }
    : { width: r.short, height: even((r.short * a.h) / a.w) };
}

/** Feature detection: what this browser can record, and why not if it can't. */
export function detectCaptureSupport() {
  const reasons = [];
  if (typeof HTMLCanvasElement === 'undefined' || !HTMLCanvasElement.prototype.captureStream) reasons.push('canvas capture');
  if (typeof window.MediaRecorder === 'undefined') reasons.push('MediaRecorder');
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !AC.prototype.createMediaStreamDestination) reasons.push('Web Audio stream output');
  const formats = [];
  if (!reasons.length) {
    for (const c of FORMAT_CANDIDATES) {
      const mimeType = c.types.find((t) => {
        try {
          return MediaRecorder.isTypeSupported(t);
        } catch {
          return false;
        }
      });
      if (mimeType) formats.push({ id: c.id, label: c.label, ext: c.ext, mimeType });
    }
    if (!formats.length) reasons.push('a supported video format');
  }
  return {
    supported: reasons.length === 0,
    formats,
    message: reasons.length
      ? `Recording isn't available in this browser (missing ${reasons.join(', ')}). Use a recent version of Chrome, Edge or Firefox.`
      : null,
  };
}

function bitrateFor({ width, height }, fps) {
  // ≈ 0.12 bits per pixel per frame at 30 fps, scaled for higher frame rates. Clamped to sane bounds.
  const bps = width * height * fps * 0.12 * (fps > 30 ? 0.8 : 1);
  return Math.round(Math.min(24e6, Math.max(4e6, bps)));
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function slug(text) {
  return String(text || 'session').toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'session';
}

export class CaptureRecorder {
  constructor({ store, engine, viz, notify }) {
    this.store = store;
    this.engine = engine;
    this.viz = viz;
    this.notify = notify;
    this.support = detectCaptureSupport();
    this.recorder = null;
    this.chunks = [];
    this.result = null; // { url, blob, ... } of the last finished recording
    this._elapsedBefore = 0; // ms recorded before the current running segment
    this._segmentStart = 0;
    this._listeners = new Set();

    this._onVisibility = () => {
      // A hidden tab stops requestAnimationFrame, so video would freeze while audio continues.
      // Pause instead, and tell the user why.
      if (document.hidden && this.state === RecordingState.RECORDING && this.canPause) {
        this.pause();
        this._hiddenPause = true;
      } else if (!document.hidden && this._hiddenPause) {
        this._hiddenPause = false;
        this.notify.info('Recording paused while TUNEXURY was in the background. Resume when you’re ready.');
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  get state() {
    return this.store.get().recording;
  }

  get canPause() {
    return typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.prototype.pause === 'function';
  }

  /** Milliseconds of recorded time (excludes paused time). */
  get elapsed() {
    if (this.state === RecordingState.RECORDING) return this._elapsedBefore + (performance.now() - this._segmentStart);
    return this._elapsedBefore;
  }

  /** Subscribe to result changes (new recording ready / discarded). */
  onResult(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    this._listeners.forEach((fn) => fn(this.result));
  }

  resolveFormat(id) {
    const { formats } = this.support;
    return formats.find((f) => f.id === id) || formats[0] || null;
  }

  /** Why recording can't start right now (or null). */
  blocker() {
    if (!this.support.supported) return this.support.message;
    if (!this.store.get().track) return 'Load a song first. Recordings capture the visuals with the music.';
    if (!this.viz.renderer) return 'Visuals are unavailable on this device, so there is nothing to record.';
    return null;
  }

  async start(options) {
    if (this.recorder) return;
    const blocked = this.blocker();
    if (blocked) {
      this.notify.error(blocked);
      return;
    }
    const format = this.resolveFormat(options.format);
    const size = outputSize(options.resolution, options.aspect);
    const fps = FRAME_RATES.includes(Number(options.fps)) ? Number(options.fps) : 30;

    let videoStream;
    let audioTrack;
    try {
      this.engine.ensureContext();
      await this.engine.resume?.();
      // Render at the export size first, so the very first captured frame is already framed.
      this.viz.setOutputSize(size);
      videoStream = this.viz.canvas.captureStream(fps);
      // Clone the shared tap's track: stopping the clone later never affects the engine.
      const tap = this.engine.getRecordingStream();
      audioTrack = tap && tap.getAudioTracks()[0]?.clone();
      if (!audioTrack) throw new Error('The audio stream for recording is unavailable.');

      const stream = new MediaStream([...videoStream.getVideoTracks(), audioTrack]);
      const recorder = new MediaRecorder(stream, {
        mimeType: format.mimeType,
        videoBitsPerSecond: bitrateFor(size, fps),
        audioBitsPerSecond: 192000,
      });
      this.chunks = [];
      this._elapsedBefore = 0;
      this._session = { format, size, fps, stream, theme: this.store.get().theme, track: this.store.get().track };

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) this.chunks.push(e.data);
      };
      recorder.onerror = (e) => this._fail(e.error || new Error('The recorder stopped unexpectedly.'));
      recorder.onstop = () => this._finish();
      recorder.start(1000); // 1 s chunks: memory is released steadily, and a crash keeps most data
      this.recorder = recorder;
      this._segmentStart = performance.now();
      this.store.set({ recording: RecordingState.RECORDING });
      this.discard(); // a new take replaces the previous result
    } catch (err) {
      console.error(err);
      videoStream?.getTracks().forEach((t) => t.stop());
      audioTrack?.stop();
      this.viz.setOutputSize(null);
      this.recorder = null;
      this.store.set({ recording: RecordingState.IDLE });
      this.notify.error(`Recording couldn't start: ${err.message || err}`);
    }
  }

  pause() {
    if (!this.recorder || this.recorder.state !== 'recording' || !this.canPause) return;
    this.recorder.pause();
    this._elapsedBefore += performance.now() - this._segmentStart;
    this.store.set({ recording: RecordingState.PAUSED });
  }

  resume() {
    if (!this.recorder || this.recorder.state !== 'paused') return;
    this._hiddenPause = false;
    this.recorder.resume();
    this._segmentStart = performance.now();
    this.store.set({ recording: RecordingState.RECORDING });
  }

  stop() {
    if (!this.recorder || this.recorder.state === 'inactive') return;
    if (this.state === RecordingState.RECORDING) this._elapsedBefore += performance.now() - this._segmentStart;
    this.store.set({ recording: RecordingState.EXPORTING });
    try {
      this.recorder.requestData?.();
    } catch {
      /* not all browsers allow requestData right before stop */
    }
    this.recorder.stop(); // → onstop → _finish
  }

  _releaseSession() {
    this._session?.stream.getTracks().forEach((t) => t.stop());
    this.viz.setOutputSize(null);
    this.recorder = null;
  }

  async _finish() {
    const session = this._session;
    const chunks = this.chunks;
    this.chunks = [];
    this._releaseSession();
    try {
      const type = session.format.mimeType.split(';')[0];
      let blob = new Blob(chunks, { type });
      if (!blob.size) throw new Error('No video data was captured.');
      const durationMs = Math.round(this._elapsedBefore);
      // Live recordings carry no total duration; write it so every player shows the right length.
      blob = session.format.id === 'webm' ? await fixWebmDuration(blob, durationMs) : await fixMp4Duration(blob, durationMs);
      const name = `tunexury-${slug(session.track?.title)}-${session.size.width}x${session.size.height}-${stamp()}.${session.format.ext}`;
      this.result = {
        url: URL.createObjectURL(blob),
        blob,
        filename: name,
        width: session.size.width,
        height: session.size.height,
        fps: session.fps,
        format: session.format,
        durationMs,
        size: blob.size,
      };
      this.store.set({ recording: RecordingState.IDLE });
      this._emit();
    } catch (err) {
      this._fail(err, { alreadyReleased: true });
    }
  }

  _fail(err, { alreadyReleased = false } = {}) {
    console.error(err);
    if (!alreadyReleased) {
      try {
        if (this.recorder && this.recorder.state !== 'inactive') {
          this.recorder.onstop = null;
          this.recorder.stop();
        }
      } catch {
        /* already stopped */
      }
      this._releaseSession();
    }
    this.chunks = [];
    this.store.set({ recording: RecordingState.IDLE });
    this.notify.error(`The recording failed: ${err.message || err}. Nothing was saved.`);
  }

  /** Drop the last result and free its memory. */
  discard({ silent = false } = {}) {
    if (!this.result) return;
    URL.revokeObjectURL(this.result.url);
    this.result = null;
    if (!silent) this._emit();
  }

  dispose() {
    document.removeEventListener('visibilitychange', this._onVisibility);
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this._releaseSession?.();
    this.discard({ silent: true });
  }
}
