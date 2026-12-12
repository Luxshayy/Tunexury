import { ACCEPT } from '../core/audio-player.js';

/**
 * File picker buttons + window-wide drag and drop. Every entry point feeds the
 * same AudioPlayer.addFiles(), so there is exactly one upload path.
 */
export function bindUpload({ player, store }) {
  const input = document.getElementById('file-input');
  const app = document.getElementById('app');
  input.accept = ACCEPT;

  const open = () => input.click();
  input.addEventListener('change', () => {
    if (input.files && input.files.length) {
      if (!store.get().track) store.set({ status: 'loading' });
      player.addFiles(input.files);
    }
    input.value = '';
  });

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="upload"], #btn-upload, #btn-add-sidebar')) open();
  });

  // Drag & drop anywhere. A depth counter avoids flicker over child elements.
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    app.classList.add('is-dragging');
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) app.classList.remove('is-dragging');
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    app.classList.remove('is-dragging');
    player.addFiles(e.dataTransfer.files);
  });

  return { open };
}
