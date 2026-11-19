import { describe, expect, it, vi } from 'vitest';
import { createTable } from './table.js';

const rows = [
  { id: '1', name: 'Bread', stock: 4 },
  { id: '2', name: 'Milk', stock: 12 },
];

function setup(extra = {}) {
  return createTable({
    caption: 'Products',
    rowKey: (row) => row.id,
    columns: [
      { key: 'name', header: 'Name', sortable: true },
      { key: 'stock', header: 'Stock', align: 'end' },
    ],
    rows,
    ...extra,
  });
}

describe('table', () => {
  it('renders rows inside a labelled, keyboard-scrollable region', () => {
    const table = setup();
    expect(table.el.getAttribute('role')).toBe('region');
    expect(table.el.getAttribute('aria-label')).toBe('Products');
    expect(table.el.getAttribute('tabindex')).toBe('0');
    expect(table.el.querySelector('caption')?.textContent).toBe('Products');
    expect([...table.el.querySelectorAll('tbody tr')].map((tr) => tr.dataset.key)).toEqual([
      '1',
      '2',
    ]);
  });

  it('shows loading, empty and error states', () => {
    const onRetry = vi.fn();
    const table = setup({ empty: { title: 'No products found' } });

    table.setLoading(true);
    expect(table.el.querySelector('table')?.getAttribute('aria-busy')).toBe('true');
    expect(table.el.querySelectorAll('.table__skeleton-row').length).toBeGreaterThan(0);

    table.setRows([]);
    expect(table.el.querySelector('tbody')?.textContent).toContain('No products found');
    expect(table.el.querySelector('td')?.getAttribute('colspan')).toBe('2');

    table.setError({ title: 'Could not load products', onRetry });
    expect(table.el.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not load products',
    );
    /** @type {HTMLButtonElement} */ (table.el.querySelector('[role="alert"] button')).click();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('requests sorting and reflects it with aria-sort', () => {
    const onSort = vi.fn();
    const table = setup({ onSort, sort: { key: 'name', direction: 'asc' } });
    const th = table.el.querySelector('th');
    expect(th?.getAttribute('aria-sort')).toBe('ascending');
    expect(table.el.querySelectorAll('th')[1].hasAttribute('aria-sort')).toBe(false);

    /** @type {HTMLButtonElement} */ (table.el.querySelector('th button')).click();
    expect(onSort).toHaveBeenCalledWith({ key: 'name', direction: 'desc' });

    table.setSort({ key: 'name', direction: 'desc' });
    expect(table.el.querySelector('th')?.getAttribute('aria-sort')).toBe('descending');
  });

  it('escapes cell text', () => {
    const table = setup({ rows: [{ id: 'x', name: '<b>bold</b>', stock: 1 }] });
    expect(table.el.querySelector('tbody b')).toBeNull();
  });
});
