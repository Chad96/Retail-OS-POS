import { h, appendChildren } from '../../core/dom/h.js';
import { icon } from '../icon/icon.js';
import { createSkeleton } from '../feedback/skeleton.js';
import { createEmptyState, createErrorState } from '../feedback/empty-state.js';
import './table.css';

/**
 * @template Row
 * @typedef {{
 *   key: string,
 *   header: string,
 *   align?: 'start' | 'end' | 'center',
 *   width?: string,
 *   sortable?: boolean,
 *   hideHeader?: boolean,
 *   render?: (row: Row) => import('../../core/dom/h.js').Child,
 * }} Column
 */

/** @typedef {{ key: string, direction: 'asc' | 'desc' }} SortState */

const SKELETON_ROWS = 5;

/**
 * Data table with built-in loading, empty and error states.
 *
 * Sorting is *controlled*: clicking a sortable header calls `onSort` with the
 * requested state and the caller supplies re-ordered rows (this is how
 * server-side sorting works for large catalogues). `aria-sort` reflects the
 * current state.
 *
 * On narrow screens the table scrolls horizontally inside a focusable,
 * labelled region rather than squashing columns.
 *
 * @template Row
 * @param {{
 *   caption: string,
 *   columns: Column<Row>[],
 *   rows?: Row[],
 *   rowKey: (row: Row) => string,
 *   sort?: SortState | null,
 *   onSort?: (sort: SortState) => void,
 *   onRowClick?: (row: Row) => void,
 *   empty?: { title: string, description?: string, icon?: import('../icon/icon.js').IconName, actions?: import('../../core/dom/h.js').Child },
 *   loading?: boolean,
 * }} options
 */
export function createTable(options) {
  /** @type {SortState | null} */
  let sort = options.sort ?? null;
  /** @type {Row[]} */
  let rows = options.rows ?? [];
  /** @type {'ready' | 'loading' | 'error'} */
  let status = options.loading ? 'loading' : 'ready';
  /** @type {{ title?: string, description?: string, onRetry?: () => void } | null} */
  let errorInfo = null;
  let emptyInfo = options.empty;

  const headRow = h('tr');
  const tbody = h('tbody');
  const table = h(
    'table',
    { class: ['table', { 'table--interactive': options.onRowClick }] },
    h('caption', { class: 'sr-only' }, options.caption),
    h('thead', null, headRow),
    tbody,
  );
  const wrapper = h(
    'div',
    { class: 'table-wrap', role: 'region', 'aria-label': options.caption, tabindex: '0' },
    table,
  );

  const renderHead = () => {
    headRow.replaceChildren(
      ...options.columns.map((column) => {
        const isSorted = sort?.key === column.key;
        const th = h('th', {
          scope: 'col',
          class: [`align-${column.align ?? 'start'}`],
          style: { width: column.width },
          'aria-sort': column.sortable
            ? isSorted
              ? sort?.direction === 'asc'
                ? 'ascending'
                : 'descending'
              : 'none'
            : undefined,
        });

        const label = column.hideHeader
          ? h('span', { class: 'sr-only' }, column.header)
          : column.header;

        if (column.sortable && options.onSort) {
          const nextDirection = isSorted && sort?.direction === 'asc' ? 'desc' : 'asc';
          th.append(
            h(
              'button',
              {
                type: 'button',
                class: ['table__sort', { 'is-sorted': isSorted }],
                onClick: () => options.onSort?.({ key: column.key, direction: nextDirection }),
              },
              label,
              icon(
                isSorted
                  ? sort?.direction === 'asc'
                    ? 'arrow-up'
                    : 'arrow-down'
                  : 'chevrons-up-down',
                {
                  size: 14,
                },
              ),
            ),
          );
        } else {
          appendChildren(th, [label]);
        }
        return th;
      }),
    );
  };

  /** @param {Node} content */
  const fullWidthRow = (content) =>
    h(
      'tr',
      { class: 'table__state-row' },
      h('td', { colspan: String(options.columns.length) }, content),
    );

  const renderBody = () => {
    table.setAttribute('aria-busy', String(status === 'loading'));

    if (status === 'loading') {
      tbody.replaceChildren(
        ...Array.from({ length: SKELETON_ROWS }, () =>
          h(
            'tr',
            { class: 'table__skeleton-row', 'aria-hidden': 'true' },
            options.columns.map((column) =>
              h(
                'td',
                { class: `align-${column.align ?? 'start'}` },
                createSkeleton({ width: '70%' }),
              ),
            ),
          ),
        ),
      );
      return;
    }

    if (status === 'error') {
      tbody.replaceChildren(
        fullWidthRow(
          createErrorState({
            title: errorInfo?.title ?? 'Could not load data',
            description: errorInfo?.description,
            onRetry: errorInfo?.onRetry,
            compact: true,
          }),
        ),
      );
      return;
    }

    if (rows.length === 0) {
      tbody.replaceChildren(
        fullWidthRow(
          createEmptyState({
            title: emptyInfo?.title ?? 'No results',
            description: emptyInfo?.description,
            icon: emptyInfo?.icon ?? 'inbox',
            actions: emptyInfo?.actions,
            compact: true,
          }),
        ),
      );
      return;
    }

    tbody.replaceChildren(
      ...rows.map((row) => {
        const tr = h(
          'tr',
          { dataset: { key: options.rowKey(row) } },
          options.columns.map((column) =>
            h(
              'td',
              { class: `align-${column.align ?? 'start'}` },
              column.render
                ? column.render(row)
                : String(/** @type {any} */ (row)[column.key] ?? ''),
            ),
          ),
        );
        if (options.onRowClick) {
          tr.addEventListener('click', (event) => {
            // Let interactive cell content (buttons, links) handle its own clicks.
            if (/** @type {Element} */ (event.target).closest('a, button, input, select')) return;
            options.onRowClick?.(row);
          });
        }
        return tr;
      }),
    );
  };

  renderHead();
  renderBody();

  return {
    el: wrapper,
    /** @param {Row[]} nextRows */
    setRows(nextRows) {
      rows = nextRows;
      status = 'ready';
      renderBody();
    },
    /** @param {boolean} loading */
    setLoading(loading) {
      status = loading ? 'loading' : 'ready';
      renderBody();
    },
    /** @param {{ title?: string, description?: string, onRetry?: () => void }} info */
    setError(info) {
      status = 'error';
      errorInfo = info;
      renderBody();
    },
    /** @param {SortState | null} nextSort */
    setSort(nextSort) {
      sort = nextSort;
      renderHead();
    },
    /**
     * Changes what an empty table says (e.g. "no products yet" versus
     * "nothing matches your search"). Takes effect the next time rows are set.
     *
     * @param {typeof emptyInfo} next
     */
    setEmpty(next) {
      emptyInfo = next;
    },
  };
}
