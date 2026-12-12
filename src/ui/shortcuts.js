/**
 * Keyboard shortcuts. Ignored while typing in inputs, and range sliders keep
 * their native arrow-key behaviour.
 *   Space play/pause · ←/→ seek 5s · M mute · F fullscreen · S settings
 *   L playlist · T next theme · 1–4 visualizations · R record / stop recording
 */
export function bindShortcuts({ store, player, themes, themeOrder, capture }) {
  const visIds = ['particles', 'spectrum', 'tunnel', 'fluid'];

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    const tag = t && t.tagName;
    const typing = tag === 'TEXTAREA' || (tag === 'INPUT' && t.type !== 'range') || t?.isContentEditable;
    if (typing) return;
    if (document.querySelector('dialog[open]')) return; // the preview dialog owns the keyboard
    const onRange = tag === 'INPUT' && t.type === 'range';
    const onButton = tag === 'BUTTON';

    switch (e.key) {
      case ' ':
        if (onButton) return; // let Space activate the focused button
        e.preventDefault();
        player.toggle();
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (onRange || t.closest?.('[role="radiogroup"]')) return;
        e.preventDefault();
        player.seekBy(e.key === 'ArrowLeft' ? -5 : 5);
        break;
      case 'm':
      case 'M':
        player.toggleMute();
        break;
      case 'f':
      case 'F':
        document.getElementById('btn-fullscreen').click();
        break;
      case 's':
      case 'S':
        document.getElementById('btn-settings').click();
        break;
      case 'l':
      case 'L':
        store.set({ playlistOpen: !store.get().playlistOpen });
        break;
      case 'r':
      case 'R':
        if (e.repeat) return;
        capture?.toggle();
        break;
      case 't':
      case 'T': {
        const i = themeOrder.indexOf(store.get().theme);
        themes.setTheme(themeOrder[(i + 1) % themeOrder.length]);
        break;
      }
      default:
        if (/^[1-4]$/.test(e.key)) store.set({ visualizer: visIds[Number(e.key) - 1] });
    }
  });
}
