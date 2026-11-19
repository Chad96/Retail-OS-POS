import { h, uniqueId } from '../../core/dom/h.js';
import './tooltip.css';

const SHOW_DELAY_MS = 350;
const GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 8;

/**
 * Attaches a tooltip to `target`. Shows on hover (after a short delay) and on
 * keyboard focus (immediately), hides on leave/blur/Escape. The tooltip is
 * rendered in <body> with fixed positioning so it is never clipped by
 * scrolling containers, and is linked via `aria-describedby`.
 *
 * Tooltips are supplementary: never put information only in a tooltip that
 * a touch user (no hover) would need.
 *
 * @param {HTMLElement} target
 * @param {string} text
 * @param {{ placement?: 'top' | 'bottom' | 'left' | 'right', when?: () => boolean }} [options]
 * @returns {() => void} detach
 */
export function attachTooltip(target, text, options = {}) {
  const placement = options.placement ?? 'top';
  const id = uniqueId('tooltip');
  const tip = h('div', { class: 'tooltip', role: 'tooltip', id, dataset: { placement } }, text);
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const show = () => {
    clearTimeout(timer);
    if (options.when && !options.when()) return;
    if (!tip.isConnected) document.body.append(tip);
    target.setAttribute('aria-describedby', id);
    position(target, tip, placement);
    tip.classList.add('is-visible');
  };

  const hide = () => {
    clearTimeout(timer);
    tip.classList.remove('is-visible');
    tip.remove();
    target.removeAttribute('aria-describedby');
  };

  const onEnter = () => {
    clearTimeout(timer);
    timer = setTimeout(show, SHOW_DELAY_MS);
  };
  /** @param {KeyboardEvent} event */
  const onKeydown = (event) => {
    if (event.key === 'Escape') hide();
  };
  const onFocus = () => {
    // Only for keyboard focus; avoids tooltips flashing on every mouse click.
    if (target.matches(':focus-visible')) show();
  };

  target.addEventListener('mouseenter', onEnter);
  target.addEventListener('mouseleave', hide);
  target.addEventListener('focus', onFocus);
  target.addEventListener('blur', hide);
  target.addEventListener('keydown', onKeydown);
  target.addEventListener('click', hide);

  return () => {
    hide();
    target.removeEventListener('mouseenter', onEnter);
    target.removeEventListener('mouseleave', hide);
    target.removeEventListener('focus', onFocus);
    target.removeEventListener('blur', hide);
    target.removeEventListener('keydown', onKeydown);
    target.removeEventListener('click', hide);
  };
}

/**
 * @param {HTMLElement} target
 * @param {HTMLElement} tip
 * @param {'top' | 'bottom' | 'left' | 'right'} placement
 */
function position(target, tip, placement) {
  const anchor = target.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  let top;
  let left;

  if (placement === 'bottom' || placement === 'top') {
    top = placement === 'top' ? anchor.top - height - GAP_PX : anchor.bottom + GAP_PX;
    left = anchor.left + anchor.width / 2 - width / 2;
  } else {
    top = anchor.top + anchor.height / 2 - height / 2;
    left = placement === 'left' ? anchor.left - width - GAP_PX : anchor.right + GAP_PX;
  }

  const maxLeft = window.innerWidth - width - VIEWPORT_MARGIN_PX;
  const maxTop = window.innerHeight - height - VIEWPORT_MARGIN_PX;
  tip.style.left = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(left, maxLeft))}px`;
  tip.style.top = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(top, maxTop))}px`;
}
