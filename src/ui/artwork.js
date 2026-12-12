/**
 * Track artwork element: embedded cover art when the file has one, otherwise a
 * generated cover derived from the title (stable per track, follows the theme).
 */
export function renderArtwork(el, track) {
  el.innerHTML = '';
  el.style.removeProperty('--art-a');
  el.style.removeProperty('--art-b');
  el.classList.remove('has-image', 'is-generated', 'is-empty');

  if (!track) {
    el.classList.add('is-empty');
    return;
  }
  if (track.artworkUrl) {
    const img = document.createElement('img');
    img.src = track.artworkUrl;
    img.alt = '';
    img.decoding = 'async';
    el.append(img);
    el.classList.add('has-image');
    return;
  }
  const seed = hash(track.title || track.name);
  el.classList.add('is-generated');
  el.style.setProperty('--art-angle', `${seed % 360}deg`);
  el.style.setProperty('--art-x', `${20 + (seed % 60)}%`);
  el.style.setProperty('--art-y', `${20 + ((seed >> 8) % 60)}%`);
  const initial = document.createElement('span');
  initial.className = 'art__initial';
  initial.textContent = (track.title || '?').trim().charAt(0).toUpperCase();
  el.append(initial);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
