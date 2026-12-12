import { Status } from './store.js';
import { readId3, parseFilename } from '../utils/id3.js';

const FORMATS = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg; codecs=opus',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
};
export const ACCEPT = Object.keys(FORMATS).map((e) => `.${e}`).concat('audio/*').join(',');

let idCounter = 0;

/**
 * AudioPlayer — owns the single persistent <audio> element and the playlist.
 * Every UI surface (player bar, playlist, keyboard, mobile controls) calls into
 * this one object, which keeps the shared store in sync.
 */
export class AudioPlayer {
  constructor({ store, engine, notify }) {
    this.store = store;
    this.engine = engine;
    this.notify = notify;
    this.el = engine.el;
    this.shuffleOrder = [];
    this._bindElement();

    const { volume, muted } = store.get();
    engine.setVolume(volume, muted);
  }

  /* ───────────────────────── Loading ───────────────────────── */

  validate(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const mime = file.type || FORMATS[ext] || '';
    if (!file.size) return { ok: false, reason: `"${file.name}" is empty.` };
    if (!mime.startsWith('audio/') && !FORMATS[ext]) {
      return { ok: false, reason: `"${file.name}" is not an audio file. Use MP3, WAV or OGG.` };
    }
    const probe = FORMATS[ext] || mime;
    if (this.el.canPlayType(probe) === '' && this.el.canPlayType(mime) === '') {
      return { ok: false, reason: `This browser can't play .${ext} files. Try MP3 or WAV instead.` };
    }
    return { ok: true, ext };
  }

  /** Adds files to the playlist. Loads the first valid one if nothing is loaded yet. */
  async addFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    // Initialise the audio graph while we are still inside the user's gesture.
    try {
      this.engine.ensureContext();
    } catch (err) {
      this._fail(err.message);
      return;
    }

    const accepted = [];
    for (const file of files) {
      const result = this.validate(file);
      if (!result.ok) {
        this.notify.error(result.reason);
        continue;
      }
      const fromName = parseFilename(file.name);
      accepted.push({
        id: `t${++idCounter}`,
        file,
        url: URL.createObjectURL(file),
        name: file.name,
        format: result.ext.toUpperCase(),
        title: fromName.title,
        artist: fromName.artist || '',
        album: '',
        artworkUrl: null,
        duration: null,
      });
    }
    if (!accepted.length) {
      if (!this.store.get().track) this.store.set({ status: Status.EMPTY });
      return;
    }

    const wasEmpty = !this.store.get().playlist.length;
    const playlist = [...this.store.get().playlist, ...accepted];
    this.store.set({ playlist });
    this._rebuildShuffle();

    if (wasEmpty || !this.store.get().track) this.load(this.store.get().playlist.indexOf(accepted[0]));
    if (accepted.length > 1 || !wasEmpty) {
      this.notify.info(`${accepted.length} track${accepted.length > 1 ? 's' : ''} added to the playlist.`);
    }

    // Metadata + duration in the background; the UI updates when each resolves.
    accepted.forEach((track) => this._enrich(track));
  }

  async _enrich(track) {
    const tags = track.format === 'MP3' ? await readId3(track.file) : {};
    const patch = {};
    if (tags.title) patch.title = tags.title;
    if (tags.artist) patch.artist = tags.artist;
    if (tags.album) patch.album = tags.album;
    if (tags.picture) patch.artworkUrl = URL.createObjectURL(tags.picture);
    if (track.duration == null) patch.duration = await probeDuration(track.url);
    this._updateTrack(track.id, patch);
  }

  _updateTrack(id, patch) {
    const playlist = this.store.get().playlist.map((t) => (t.id === id ? Object.assign(t, patch) : t));
    const current = this.store.get().track;
    this.store.set({
      playlist: [...playlist],
      track: current && current.id === id ? { ...current, ...patch } : current,
    });
  }

  load(index, { autoplay = false } = {}) {
    const { playlist } = this.store.get();
    const track = playlist[index];
    if (!track) return;
    this._autoplay = autoplay;
    this.store.set({
      track: { ...track },
      trackIndex: index,
      status: Status.LOADING,
      error: null,
      currentTime: 0,
      duration: track.duration || 0,
    });
    this.el.src = track.url;
    this.el.load();
  }

  /* ───────────────────────── Transport ───────────────────────── */

  async play() {
    const { track, status } = this.store.get();
    if (!track) return;
    if (status === Status.ERROR) return;
    try {
      await this.engine.resume();
      await this.el.play();
    } catch (err) {
      if (err && err.name === 'NotAllowedError') {
        this.notify.info('Press play to start the audio. Your browser blocked automatic playback.');
        this.store.set({ status: Status.READY });
      } else if (err && err.name !== 'AbortError') {
        this._fail(`Playback failed: ${err.message || err.name}`);
      }
    }
  }

  pause() {
    this.el.pause();
  }

  toggle() {
    const { status } = this.store.get();
    if (status === Status.PLAYING) this.pause();
    else this.play();
  }

  seek(seconds) {
    const d = this.el.duration;
    if (!Number.isFinite(d)) return;
    this.el.currentTime = Math.min(Math.max(0, seconds), d - 0.05);
    this.store.set({ currentTime: this.el.currentTime });
  }

  seekBy(delta) {
    this.seek(this.el.currentTime + delta);
  }

  setVolume(volume) {
    const v = Math.min(1, Math.max(0, volume));
    this.store.set({ volume: v, muted: v === 0 ? true : false });
    this.engine.setVolume(v, v === 0);
  }

  toggleMute() {
    const { muted, volume } = this.store.get();
    const nextMuted = !muted;
    const nextVolume = !nextMuted && volume === 0 ? 0.6 : volume;
    this.store.set({ muted: nextMuted, volume: nextVolume });
    this.engine.setVolume(nextVolume, nextMuted);
  }

  next({ fromEnded = false } = {}) {
    const { playlist, trackIndex, repeat, shuffle, status } = this.store.get();
    if (!playlist.length) return;
    const wasPlaying = status === Status.PLAYING || fromEnded;
    let nextIndex;
    if (shuffle && playlist.length > 1) {
      const pos = this.shuffleOrder.indexOf(trackIndex);
      if (pos === this.shuffleOrder.length - 1) {
        if (fromEnded && repeat === 'off') return this._endOfPlaylist();
        this._rebuildShuffle(trackIndex);
        nextIndex = this.shuffleOrder[1] ?? this.shuffleOrder[0];
      } else {
        nextIndex = this.shuffleOrder[pos + 1];
      }
    } else {
      nextIndex = trackIndex + 1;
      if (nextIndex >= playlist.length) {
        if (fromEnded && repeat === 'off') return this._endOfPlaylist();
        nextIndex = 0;
      }
    }
    this.load(nextIndex, { autoplay: wasPlaying });
  }

  prev() {
    const { playlist, trackIndex, shuffle, status } = this.store.get();
    if (!playlist.length) return;
    if (this.el.currentTime > 3) return this.seek(0);
    const wasPlaying = status === Status.PLAYING;
    let prevIndex;
    if (shuffle && playlist.length > 1) {
      const pos = this.shuffleOrder.indexOf(trackIndex);
      prevIndex = this.shuffleOrder[(pos - 1 + this.shuffleOrder.length) % this.shuffleOrder.length];
    } else {
      prevIndex = (trackIndex - 1 + playlist.length) % playlist.length;
    }
    this.load(prevIndex, { autoplay: wasPlaying });
  }

  cycleRepeat() {
    const order = ['off', 'all', 'one'];
    const repeat = order[(order.indexOf(this.store.get().repeat) + 1) % order.length];
    this.store.set({ repeat });
    return repeat;
  }

  toggleShuffle() {
    const shuffle = !this.store.get().shuffle;
    this.store.set({ shuffle });
    this._rebuildShuffle();
    return shuffle;
  }

  /* ───────────────────────── Playlist ───────────────────────── */

  playAt(index) {
    if (index === this.store.get().trackIndex) return this.play();
    this.load(index, { autoplay: true });
  }

  remove(id) {
    const { playlist, trackIndex } = this.store.get();
    const index = playlist.findIndex((t) => t.id === id);
    if (index < 0) return;
    const [removed] = playlist.splice(index, 1);
    releaseTrack(removed);
    const nextPlaylist = [...playlist];

    if (!nextPlaylist.length) return this.clear();

    if (index === trackIndex) {
      const wasPlaying = this.store.get().status === Status.PLAYING;
      this.store.set({ playlist: nextPlaylist });
      this.load(Math.min(index, nextPlaylist.length - 1), { autoplay: wasPlaying });
    } else {
      this.store.set({ playlist: nextPlaylist, trackIndex: index < trackIndex ? trackIndex - 1 : trackIndex });
    }
    this._rebuildShuffle();
  }

  clear() {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
    this.store.get().playlist.forEach(releaseTrack);
    this.store.set({
      playlist: [], track: null, trackIndex: -1, status: Status.EMPTY,
      currentTime: 0, duration: 0, error: null,
    });
    this.shuffleOrder = [];
  }

  dispose() {
    this.store.get().playlist.forEach(releaseTrack);
  }

  /* ───────────────────────── Internals ───────────────────────── */

  /** Random order that starts with the current track, so "next" always moves somewhere new. */
  _rebuildShuffle(startIndex = this.store.get().trackIndex) {
    const n = this.store.get().playlist.length;
    const rest = [...Array(n).keys()].filter((i) => i !== startIndex);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    this.shuffleOrder = startIndex >= 0 && startIndex < n ? [startIndex, ...rest] : rest;
  }

  _endOfPlaylist() {
    this.store.set({ status: Status.PAUSED });
  }

  _fail(message) {
    this.store.set({ status: Status.ERROR, error: message });
    this.notify.error(message);
  }

  _bindElement() {
    const el = this.el;
    el.preload = 'auto';

    el.addEventListener('loadedmetadata', () => {
      this.store.set({ duration: el.duration });
      const { track } = this.store.get();
      if (track && !track.duration) this._updateTrack(track.id, { duration: el.duration });
    });
    el.addEventListener('canplay', () => {
      if (this.store.get().status !== Status.LOADING) return;
      this.store.set({ status: Status.READY });
      if (this._autoplay) {
        this._autoplay = false;
        this.play();
      }
    });
    el.addEventListener('playing', () => this.store.set({ status: Status.PLAYING }));
    el.addEventListener('pause', () => {
      const { status } = this.store.get();
      if (status === Status.PLAYING) this.store.set({ status: Status.PAUSED });
    });
    el.addEventListener('timeupdate', () => this.store.set({ currentTime: el.currentTime }));
    el.addEventListener('ended', () => {
      if (this.store.get().repeat === 'one') {
        el.currentTime = 0;
        this.play();
      } else {
        this.next({ fromEnded: true });
      }
    });
    el.addEventListener('error', () => {
      if (!el.getAttribute('src')) return; // cleared on purpose
      const code = el.error ? el.error.code : 0;
      const messages = {
        1: 'Loading was interrupted.',
        2: 'A network error stopped the file from loading.',
        3: 'The file is damaged or uses an encoding this browser cannot decode.',
        4: 'The file is damaged or in a format this browser cannot play.',
      };
      this._fail(`Couldn't play "${this.store.get().track?.name ?? 'track'}". ${messages[code] || 'Unknown error.'}`);
    });
  }
}

function releaseTrack(track) {
  if (!track) return;
  URL.revokeObjectURL(track.url);
  if (track.artworkUrl) URL.revokeObjectURL(track.artworkUrl);
}

function probeDuration(url) {
  return new Promise((resolve) => {
    const probe = new Audio();
    probe.preload = 'metadata';
    const done = (value) => {
      probe.removeAttribute('src');
      probe.load();
      resolve(value);
    };
    probe.addEventListener('loadedmetadata', () => done(Number.isFinite(probe.duration) ? probe.duration : null), { once: true });
    probe.addEventListener('error', () => done(null), { once: true });
    probe.src = url;
  });
}
