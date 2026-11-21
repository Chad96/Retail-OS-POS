import { describe, expect, it } from 'vitest';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../errors/app-error.js';
import { mapDbError, throwIfError } from './db-errors.js';

describe('mapDbError()', () => {
  it.each([
    ['RO001', ForbiddenError, 403],
    ['RO002', NotFoundError, 404],
    ['RO003', ConflictError, 409],
    ['RO004', ValidationError, 400],
    ['23505', ConflictError, 409],
    ['23514', ValidationError, 400],
    ['23503', ValidationError, 400],
  ])('maps SQLSTATE %s to the right application error', (code, errorClass, status) => {
    const mapped = mapDbError({ code, message: 'message from the database function' });
    expect(mapped).toBeInstanceOf(errorClass);
    expect((mapped as AppError).statusCode).toBe(status);
  });

  it('keeps the message of our own RO* errors (written for users)', () => {
    expect(
      mapDbError({ code: 'RO003', message: 'a business needs at least one active owner' }).message,
    ).toBe('a business needs at least one active owner');
  });

  it('hides the detail of constraint violations', () => {
    const mapped = mapDbError({
      code: '23505',
      message: 'duplicate key value violates unique constraint "branches_business_id_code_key"',
    });
    expect(mapped.message).not.toContain('branches_business_id_code_key');
  });

  it('turns unknown database failures into a plain Error (becomes a generic 500)', () => {
    const mapped = mapDbError({ code: 'XX000', message: 'internal detail' });
    expect(mapped).not.toBeInstanceOf(AppError);
    expect(mapped).toBeInstanceOf(Error);
  });
});

describe('throwIfError()', () => {
  it('does nothing without an error and throws the mapped error otherwise', () => {
    expect(() => throwIfError(null)).not.toThrow();
    expect(() => throwIfError({ code: 'RO001', message: 'nope' })).toThrow(ForbiddenError);
  });
});
