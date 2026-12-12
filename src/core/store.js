/**
 * Tiny observable store. This is the single shared application state:
 * playback, track, playlist, theme, visualizer, settings and recording state
 * all live here so every module reads the same truth.
 *
 * High-frequency audio data (FFT / waveform) is deliberately NOT stored here;
 * visualizers pull it from the AudioEngine each frame to avoid churn.
 */
export function createStore(initial) {
  let state = { ...initial };
  const subscribers = new Set();

  return {
    get: () => state,

    set(patch) {
      const prev = state;
      const changed = [];
      for (const key of Object.keys(patch)) {
        if (prev[key] !== patch[key]) changed.push(key);
      }
      if (!changed.length) return;
      state = { ...prev, ...patch };
      for (const sub of subscribers) {
        if (!sub.keys || sub.keys.some((k) => changed.includes(k))) sub.fn(state, prev);
      }
    },

    /** Subscribe to a list of keys (or null for everything). Returns an unsubscribe fn. */
    subscribe(keys, fn, { immediate = false } = {}) {
      const sub = { keys, fn };
      subscribers.add(sub);
      if (immediate) fn(state, state);
      return () => subscribers.delete(sub);
    },
  };
}

/** Explicit application states (spec §11). */
export const Status = Object.freeze({
  EMPTY: 'empty',
  LOADING: 'loading',
  READY: 'ready',
  PLAYING: 'playing',
  PAUSED: 'paused',
  ERROR: 'error',
});

/** Recording states, used from Phase 5 on. Present now so the shape is stable. */
export const RecordingState = Object.freeze({
  IDLE: 'idle',
  RECORDING: 'recording',
  PAUSED: 'paused',
  EXPORTING: 'exporting',
});
