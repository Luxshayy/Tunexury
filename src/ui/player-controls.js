import { Status } from '../core/store.js';
import { formatTime } from '../utils/format-time.js';
import { hydrateIcons, setIcon } from '../utils/icons.js';
import { renderArtwork } from './artwork.js';

/** Bottom music player. All controls call the shared AudioPlayer. */
export class PlayerControls {
  constructor({ root, store, player }) {
    this.root = root;
    this.store = store;
    this.player = player;
    this.seeking = false;
    this._render();
    this._bind();

    store.subscribe(['track'], (s) => this._renderTrack(s), { immediate: true });
    store.subscribe(['status'], (s) => this._renderStatus(s), { immediate: true });
    store.subscribe(['currentTime', 'duration'], (s) => this._renderTime(s), { immediate: true });
    store.subscribe(['volume', 'muted'], (s) => this._renderVolume(s), { immediate: true });
    store.subscribe(['repeat', 'shuffle'], (s) => this._renderModes(s), { immediate: true });
    store.subscribe(['playlist', 'playlistOpen'], (s) => this._renderPlaylistButton(s), { immediate: true });
  }

  _render() {
    this.root.innerHTML = `
      <div class="player__progress-line" aria-hidden="true"><span></span></div>
      <div class="player__track">
        <div class="art" data-ref="art"></div>
        <div class="player__meta">
          <p class="player__title" data-ref="title">No track loaded</p>
          <p class="player__artist" data-ref="artist">Add music to begin</p>
        </div>
      </div>
      <div class="player__center">
        <div class="transport">
          <button class="icon-btn icon-btn--sm toggle" type="button" data-ref="shuffle" aria-label="Shuffle" aria-pressed="false" data-tip="Shuffle"><i data-icon="shuffle" data-size="17"></i></button>
          <button class="icon-btn" type="button" data-ref="prev" aria-label="Previous track" data-tip="Previous"><i data-icon="skip-back"></i></button>
          <button class="play-btn" type="button" data-ref="play" aria-label="Play" data-tip="Play / pause (Space)"><i data-icon="play" data-size="22"></i></button>
          <button class="icon-btn" type="button" data-ref="next" aria-label="Next track" data-tip="Next"><i data-icon="skip-forward"></i></button>
          <button class="icon-btn icon-btn--sm toggle" type="button" data-ref="repeat" aria-label="Repeat: off" aria-pressed="false" data-tip="Repeat"><i data-icon="repeat" data-size="17"></i></button>
        </div>
        <div class="timeline">
          <span class="time" data-ref="current">0:00</span>
          <input class="range range--seek" data-ref="seek" type="range" min="0" max="1" step="any" value="0" aria-label="Seek" aria-valuetext="0:00 of 0:00" />
          <span class="time time--total" data-ref="duration">0:00</span>
        </div>
      </div>
      <div class="player__right">
        <div class="volume">
          <button class="icon-btn icon-btn--sm" type="button" data-ref="mute" aria-label="Mute" data-tip="Mute (M)"><i data-icon="volume-2" data-size="17"></i></button>
          <input class="range range--volume" data-ref="volume" type="range" min="0" max="1" step="0.01" value="0.8" aria-label="Volume" />
        </div>
        <button class="icon-btn" type="button" data-ref="playlist" aria-label="Open playlist" aria-controls="playlist" aria-expanded="false" data-tip="Playlist (L)">
          <i data-icon="list-music"></i><span class="badge" data-ref="count" hidden></span>
        </button>
      </div>`;
    hydrateIcons(this.root);
    this.r = {};
    this.root.querySelectorAll('[data-ref]').forEach((el) => (this.r[el.dataset.ref] = el));
    this.progressLine = this.root.querySelector('.player__progress-line span');
  }

  _bind() {
    const { r, player, store } = this;
    r.play.addEventListener('click', () => {
      if (!store.get().track) return document.getElementById('file-input').click();
      player.toggle();
    });
    r.prev.addEventListener('click', () => player.prev());
    r.next.addEventListener('click', () => player.next());
    r.shuffle.addEventListener('click', () => player.toggleShuffle());
    r.repeat.addEventListener('click', () => player.cycleRepeat());
    r.mute.addEventListener('click', () => player.toggleMute());
    r.volume.addEventListener('input', () => player.setVolume(Number(r.volume.value)));
    r.playlist.addEventListener('click', () => store.set({ playlistOpen: !store.get().playlistOpen, settingsOpen: store.get().settingsOpen && !window.matchMedia('(max-width: 1179px)').matches }));

    r.seek.addEventListener('input', () => {
      this.seeking = true;
      const t = Number(r.seek.value);
      r.current.textContent = formatTime(t);
      this._fill(r.seek, t, Number(r.seek.max));
    });
    r.seek.addEventListener('change', () => {
      player.seek(Number(r.seek.value));
      this.seeking = false;
    });
  }

  _renderTrack(s) {
    const t = s.track;
    renderArtwork(this.r.art, t);
    this.r.title.textContent = t ? t.title : 'No track loaded';
    this.r.title.title = t ? t.title : '';
    this.r.artist.textContent = t ? (t.artist || t.album || `${t.format} file`) : 'Add music to begin';
    const disabled = !t;
    [this.r.prev, this.r.next, this.r.seek].forEach((el) => (el.disabled = disabled));
    if (!t) this.r.play.setAttribute('aria-label', 'Add music');
  }

  _renderStatus(s) {
    const { play } = this.r;
    const playing = s.status === Status.PLAYING;
    const loading = s.status === Status.LOADING;
    setIcon(play, loading ? 'loader' : playing ? 'pause' : 'play', 22);
    play.classList.toggle('is-loading', loading);
    play.classList.toggle('is-playing', playing);
    play.disabled = s.status === Status.ERROR && s.playlist.length <= 1;
    if (s.track) play.setAttribute('aria-label', loading ? 'Loading track' : playing ? 'Pause' : 'Play');
    this.root.classList.toggle('is-active', !!s.track);
  }

  _renderTime(s) {
    const d = Number.isFinite(s.duration) ? s.duration : 0;
    const { seek, current, duration } = this.r;
    duration.textContent = formatTime(d);
    seek.max = String(d || 1);
    if (!this.seeking) {
      seek.value = String(s.currentTime);
      current.textContent = formatTime(s.currentTime);
      this._fill(seek, s.currentTime, d);
    }
    seek.setAttribute('aria-valuetext', `${formatTime(s.currentTime)} of ${formatTime(d)}`);
    this.progressLine.style.transform = `scaleX(${d ? s.currentTime / d : 0})`;
  }

  _renderVolume(s) {
    const v = s.muted ? 0 : s.volume;
    this.r.volume.value = String(v);
    this._fill(this.r.volume, v, 1);
    setIcon(this.r.mute, s.muted || s.volume === 0 ? 'volume-x' : s.volume < 0.5 ? 'volume-1' : 'volume-2', 17);
    this.r.mute.setAttribute('aria-label', s.muted ? 'Unmute' : 'Mute');
    this.r.volume.setAttribute('aria-valuetext', s.muted ? 'Muted' : `${Math.round(s.volume * 100)}%`);
  }

  _renderModes(s) {
    const { shuffle, repeat } = this.r;
    shuffle.setAttribute('aria-pressed', String(s.shuffle));
    shuffle.dataset.tip = s.shuffle ? 'Shuffle on' : 'Shuffle off';
    repeat.setAttribute('aria-pressed', String(s.repeat !== 'off'));
    setIcon(repeat, s.repeat === 'one' ? 'repeat-1' : 'repeat', 17);
    const label = { off: 'Repeat: off', all: 'Repeat: playlist', one: 'Repeat: this track' }[s.repeat];
    repeat.setAttribute('aria-label', label);
    repeat.dataset.tip = label;
  }

  _renderPlaylistButton(s) {
    const { count, playlist } = this.r;
    count.hidden = s.playlist.length < 2;
    count.textContent = String(s.playlist.length);
    playlist.setAttribute('aria-expanded', String(s.playlistOpen));
  }

  _fill(input, value, max) {
    input.style.setProperty('--fill', `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%`);
  }
}
