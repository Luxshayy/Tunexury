import { Status } from '../core/store.js';
import { formatTime } from '../utils/format-time.js';
import { hydrateIcons, icon } from '../utils/icons.js';
import { renderArtwork } from './artwork.js';

/** Playlist drawer: track list, add, remove, clear, plus volume for small screens. */
export class Playlist {
  constructor({ root, store, player }) {
    this.root = root;
    this.store = store;
    this.player = player;
    root.innerHTML = `
      <div class="playlist__head">
        <h2 class="playlist__title">Playlist <span class="playlist__count" data-ref="count"></span></h2>
        <button class="icon-btn" type="button" data-ref="close" aria-label="Close playlist"><i data-icon="x"></i></button>
      </div>
      <div class="playlist__volume">
        <i data-icon="volume-2" data-size="16"></i>
        <input class="range range--volume" data-ref="volume" type="range" min="0" max="1" step="0.01" aria-label="Volume" />
      </div>
      <ol class="playlist__list" data-ref="list"></ol>
      <div class="playlist__empty" data-ref="empty">
        <p>Your playlist is empty.</p>
      </div>
      <div class="playlist__foot">
        <button class="btn btn--quiet" type="button" data-action="upload"><i data-icon="plus" data-size="16"></i><span>Add files</span></button>
        <button class="btn btn--quiet btn--danger" type="button" data-ref="clear"><i data-icon="trash" data-size="16"></i><span>Clear playlist</span></button>
      </div>`;
    hydrateIcons(root);
    this.r = {};
    root.querySelectorAll('[data-ref]').forEach((el) => (this.r[el.dataset.ref] = el));

    this.r.close.addEventListener('click', () => store.set({ playlistOpen: false }));
    this.r.clear.addEventListener('click', () => player.clear());
    this.r.volume.addEventListener('input', () => player.setVolume(Number(this.r.volume.value)));
    this.r.list.addEventListener('click', (e) => {
      const row = e.target.closest('[data-id]');
      if (!row) return;
      if (e.target.closest('[data-remove]')) return player.remove(row.dataset.id);
      const index = store.get().playlist.findIndex((t) => t.id === row.dataset.id);
      if (index >= 0) player.playAt(index);
    });

    store.subscribe(['playlist', 'trackIndex', 'status'], (s) => this._renderList(s), { immediate: true });
    store.subscribe(['volume', 'muted'], (s) => {
      const v = s.muted ? 0 : s.volume;
      this.r.volume.value = String(v);
      this.r.volume.style.setProperty('--fill', `${v * 100}%`);
    }, { immediate: true });
  }

  _renderList(s) {
    const { list, empty, count, clear } = this.r;
    count.textContent = s.playlist.length ? String(s.playlist.length) : '';
    empty.hidden = s.playlist.length > 0;
    clear.disabled = !s.playlist.length;
    const frag = document.createDocumentFragment();
    s.playlist.forEach((t, i) => {
      const li = document.createElement('li');
      li.className = 'pl-row';
      li.dataset.id = t.id;
      const current = i === s.trackIndex;
      li.classList.toggle('is-current', current);
      li.classList.toggle('is-playing', current && s.status === Status.PLAYING);

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'pl-row__main';
      main.setAttribute('aria-label', `${current && s.status === Status.PLAYING ? 'Now playing' : 'Play'}: ${t.title}${t.artist ? ` by ${t.artist}` : ''}`);
      if (current) main.setAttribute('aria-current', 'true');
      const art = document.createElement('span');
      art.className = 'art art--sm';
      renderArtwork(art, t);
      const text = document.createElement('span');
      text.className = 'pl-row__text';
      text.innerHTML = '<span class="pl-row__title"></span><span class="pl-row__artist"></span>';
      text.firstChild.textContent = t.title;
      text.lastChild.textContent = t.artist || t.format;
      const dur = document.createElement('span');
      dur.className = 'pl-row__dur';
      dur.textContent = t.duration ? formatTime(t.duration) : '–';
      if (current && s.status === Status.PLAYING) {
        const eq = document.createElement('span');
        eq.className = 'eq';
        eq.setAttribute('aria-hidden', 'true');
        eq.innerHTML = '<i></i><i></i><i></i>';
        art.append(eq);
      }
      main.append(art, text, dur);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn icon-btn--sm pl-row__remove';
      remove.dataset.remove = '';
      remove.setAttribute('aria-label', `Remove ${t.title} from playlist`);
      remove.append(icon('x', 15));

      li.append(main, remove);
      frag.append(li);
    });
    list.replaceChildren(frag);
  }
}
