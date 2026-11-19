import { h } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import './pagination.css';

/**
 * Pure helper: which page numbers to show. Always includes the first and
 * last page, `siblings` pages either side of the current page, and an
 * ellipsis ('…') for gaps of two or more pages.
 *
 * @param {number} current 1-based
 * @param {number} totalPages
 * @param {number} [siblings]
 * @returns {Array<number | '…'>}
 */
export function getPageItems(current, totalPages, siblings = 1) {
  if (totalPages <= 0) return [];
  const pages = new Set([1, totalPages]);
  for (let page = current - siblings; page <= current + siblings; page += 1) {
    if (page >= 1 && page <= totalPages) pages.add(page);
  }
  const sorted = [...pages].sort((a, b) => a - b);

  /** @type {Array<number | '…'>} */
  const items = [];
  sorted.forEach((page, index) => {
    const previous = sorted[index - 1];
    if (previous !== undefined) {
      if (page - previous === 2) items.push(previous + 1);
      else if (page - previous > 2) items.push('…');
    }
    items.push(page);
  });
  return items;
}

/**
 * Pagination control with a range summary ("Showing 21–40 of 134").
 * Controlled: it reports page changes via `onChange`; the caller fetches
 * data and calls `update()` with the new state.
 *
 * @param {{
 *   page: number,
 *   pageSize: number,
 *   total: number,
 *   onChange: (page: number) => void,
 *   label?: string,
 * }} options
 */
export function createPagination(options) {
  let state = { page: options.page, pageSize: options.pageSize, total: options.total };

  const summary = h('p', { class: 'pagination__summary', 'aria-live': 'polite' });
  const list = h('ul', { class: 'pagination__pages' });
  const root = h(
    'nav',
    { class: 'pagination', 'aria-label': options.label ?? 'Pagination' },
    summary,
    list,
  );

  /**
   * @param {string} label
   * @param {number} target
   * @param {{ disabled?: boolean, current?: boolean, content?: import('../../core/dom/h.js').Child }} [extra]
   */
  const pageButton = (label, target, extra = {}) =>
    h(
      'li',
      null,
      h(
        'button',
        {
          type: 'button',
          class: ['pagination__button', { 'is-current': extra.current }],
          'aria-label': label,
          'aria-current': extra.current ? 'page' : undefined,
          disabled: extra.disabled,
          onClick: () => {
            if (!extra.current) options.onChange(target);
          },
        },
        extra.content ?? String(target),
      ),
    );

  const render = () => {
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    const page = Math.min(Math.max(1, state.page), totalPages);
    const from = state.total === 0 ? 0 : (page - 1) * state.pageSize + 1;
    const to = Math.min(page * state.pageSize, state.total);

    summary.textContent =
      state.total === 0
        ? 'No results'
        : `Showing ${from.toLocaleString('en-ZA')}–${to.toLocaleString('en-ZA')} of ${state.total.toLocaleString('en-ZA')}`;

    list.replaceChildren(
      pageButton('Previous page', page - 1, {
        disabled: page <= 1,
        content: icon('chevron-left', { size: 16 }),
      }),
      ...getPageItems(page, totalPages).map((item) =>
        item === '…'
          ? h('li', { class: 'pagination__gap', 'aria-hidden': 'true' }, '…')
          : pageButton(`Page ${item}`, item, { current: item === page }),
      ),
      pageButton('Next page', page + 1, {
        disabled: page >= totalPages,
        content: icon('chevron-right', { size: 16 }),
      }),
    );
  };

  render();

  return {
    el: root,
    /** @param {Partial<typeof state>} next */
    update(next) {
      state = { ...state, ...next };
      render();
    },
  };
}
