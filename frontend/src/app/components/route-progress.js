import { h } from '../../core/dom/h.js';
import './route-progress.css';

const SHOW_DELAY_MS = 150;

/**
 * Thin top-of-page progress bar shown while a route's code chunk loads.
 * Only appears if loading takes longer than SHOW_DELAY_MS, so fast (cached)
 * navigations never flash it.
 */
export function createRouteProgress() {
  const el = h('div', { class: 'route-progress', 'aria-hidden': 'true' });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  return {
    el,
    start() {
      clearTimeout(timer);
      timer = setTimeout(() => el.classList.add('is-active'), SHOW_DELAY_MS);
    },
    done() {
      clearTimeout(timer);
      el.classList.remove('is-active');
    },
  };
}
