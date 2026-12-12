import { gsap } from 'gsap';
import { icon } from '../utils/icons.js';

const MAX_VISIBLE = 3;

/** Toast notifications. Each carries an icon and text, so meaning never relies on colour alone. */
export class Notifier {
  constructor(container) {
    this.container = container;
  }

  info(message, opts) {
    return this._show('info', message, opts);
  }

  success(message, opts) {
    return this._show('success', message, opts);
  }

  error(message, opts) {
    return this._show('error', message, { duration: 7000, ...opts });
  }

  _show(kind, message, { duration = 4200 } = {}) {
    while (this.container.children.length >= MAX_VISIBLE) this.container.firstElementChild.remove();

    const el = document.createElement('div');
    el.className = `toast toast--${kind}`;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.append(icon(kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'info', 16));
    const text = document.createElement('p');
    text.textContent = message;
    el.append(text);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast__close';
    close.setAttribute('aria-label', 'Dismiss notification');
    close.append(icon('x', 14));
    el.append(close);
    this.container.append(el);

    gsap.fromTo(el, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power2.out' });
    const dismiss = () => {
      clearTimeout(timer);
      gsap.to(el, { opacity: 0, y: -4, duration: 0.2, onComplete: () => el.remove() });
    };
    const timer = setTimeout(dismiss, duration);
    close.addEventListener('click', dismiss);
    return dismiss;
  }
}
