import { describe, expect, it, vi } from 'vitest';
import { createPagination, getPageItems } from './pagination.js';

describe('getPageItems()', () => {
  it.each([
    [1, 1, [1]],
    [1, 5, [1, 2, '…', 5]],
    [5, 10, [1, '…', 4, 5, 6, '…', 10]],
    [3, 10, [1, 2, 3, 4, '…', 10]],
    [10, 10, [1, '…', 9, 10]],
    [4, 8, [1, 2, 3, 4, 5, '…', 8]],
  ])('page %i of %i', (current, total, expected) => {
    expect(getPageItems(current, total)).toEqual(expected);
  });

  it('never uses an ellipsis to hide a single page', () => {
    expect(getPageItems(4, 6)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('handles zero pages', () => {
    expect(getPageItems(1, 0)).toEqual([]);
  });
});

describe('createPagination()', () => {
  it('summarises the range and marks the current page', () => {
    const pagination = createPagination({ page: 2, pageSize: 20, total: 134, onChange: vi.fn() });
    expect(pagination.el.querySelector('.pagination__summary')?.textContent).toBe(
      'Showing 21–40 of 134',
    );
    expect(pagination.el.querySelector('[aria-current="page"]')?.textContent).toBe('2');
  });

  it('disables previous/next at the bounds and reports page changes', () => {
    const onChange = vi.fn();
    const pagination = createPagination({ page: 1, pageSize: 10, total: 25, onChange });
    const prev = pagination.el.querySelector('[aria-label="Previous page"]');
    const next = pagination.el.querySelector('[aria-label="Next page"]');
    expect(prev?.hasAttribute('disabled')).toBe(true);
    /** @type {HTMLButtonElement} */ (next).click();
    expect(onChange).toHaveBeenCalledWith(2);

    pagination.update({ page: 3 });
    expect(pagination.el.querySelector('[aria-label="Next page"]')?.hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('shows "No results" when empty', () => {
    const pagination = createPagination({ page: 1, pageSize: 10, total: 0, onChange: vi.fn() });
    expect(pagination.el.querySelector('.pagination__summary')?.textContent).toBe('No results');
  });
});
