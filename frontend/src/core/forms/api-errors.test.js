import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client.js';
import { applyApiFieldErrors, describeApiError } from './api-errors.js';

const field = () => ({ setError: vi.fn(), focus: vi.fn() });

describe('applyApiFieldErrors()', () => {
  it('maps the API’s field errors onto form fields and focuses the first', () => {
    const name = field();
    const code = field();
    const error = new ApiError('Request validation failed', 400, {
      fieldErrors: { name: ['Too short'], branchCode: ['Use 2-12 letters'], unknown: ['ignored'] },
    });

    expect(applyApiFieldErrors(error, { name, branchCode: code })).toBe(true);
    expect(name.setError).toHaveBeenCalledWith('Too short');
    expect(code.setError).toHaveBeenCalledWith('Use 2-12 letters');
    expect(name.focus).toHaveBeenCalledOnce();
    expect(code.focus).not.toHaveBeenCalled();
  });

  it('does nothing for other errors', () => {
    const name = field();
    expect(
      applyApiFieldErrors(new ApiError('x', 500, { fieldErrors: { name: ['a'] } }), { name }),
    ).toBe(false);
    expect(applyApiFieldErrors(new ApiError('x', 400), { name })).toBe(false);
    expect(applyApiFieldErrors(new Error('x'), { name })).toBe(false);
    expect(name.setError).not.toHaveBeenCalled();
  });
});

describe('describeApiError()', () => {
  it('shows our own 4xx messages, hides server failures and explains network problems', () => {
    expect(describeApiError(new ApiError('Branch not found', 404))).toBe('Branch not found');
    expect(describeApiError(new ApiError('boom: internal detail', 500))).toBe(
      'Something went wrong. Please try again.',
    );
    expect(describeApiError(new ApiError('slow down', 429))).toMatch(/Too many requests/);
    expect(describeApiError(new TypeError('Failed to fetch'))).toMatch(
      /Could not reach the server/,
    );
    expect(describeApiError(new Error('weird'), 'Custom fallback')).toBe('Custom fallback');
  });
});
