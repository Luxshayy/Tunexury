import {
  createElement,
  Orbit, AudioLines, Aperture, Droplets,
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1,
  Volume2, Volume1, VolumeX, ListMusic, SlidersHorizontal, Maximize, Minimize,
  Upload, X, Trash2, Save, RotateCcw, Music, CircleAlert, Info, Check, Plus,
  LoaderCircle, FileAudio,
  Video, Square, Download, CircleDot,
} from 'lucide';

// Only the icons we use are imported, so the bundle stays small.
const ICONS = {
  orbit: Orbit, 'audio-lines': AudioLines, aperture: Aperture, droplets: Droplets,
  play: Play, pause: Pause, 'skip-back': SkipBack, 'skip-forward': SkipForward,
  shuffle: Shuffle, repeat: Repeat, 'repeat-1': Repeat1,
  'volume-2': Volume2, 'volume-1': Volume1, 'volume-x': VolumeX,
  'list-music': ListMusic, sliders: SlidersHorizontal, maximize: Maximize, minimize: Minimize,
  upload: Upload, x: X, trash: Trash2, save: Save, 'rotate-ccw': RotateCcw, music: Music,
  alert: CircleAlert, info: Info, check: Check, plus: Plus, loader: LoaderCircle,
  'file-audio': FileAudio,
  video: Video, stop: Square, download: Download, record: CircleDot,
};

export function icon(name, size = 18) {
  const node = ICONS[name];
  if (!node) throw new Error(`Unknown icon: ${name}`);
  return createElement(node, { width: size, height: size, 'stroke-width': 1.6, 'aria-hidden': 'true' });
}

/** Replace every <i data-icon="name"> inside root with its SVG. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach((el) => {
    const svg = icon(el.dataset.icon, Number(el.dataset.size) || 18);
    if (el.className) svg.setAttribute('class', el.className);
    el.replaceWith(svg);
  });
}

/** Swap the icon inside a button (first svg child). */
export function setIcon(button, name, size = 18) {
  const current = button.querySelector('svg');
  const next = icon(name, size);
  if (current) current.replaceWith(next);
  else button.prepend(next);
}
