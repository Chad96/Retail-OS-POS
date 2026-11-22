import { describe, expect, it } from 'vitest';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../errors/app-error.js';
import { mapDbError, pastTheEnd, throwIfError } from './db-errors.js';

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

  it.each([
    ['duplicate key value violates unique constraint "product_variants_business_sku_key"', /SKU/],
    ['duplicate key value violates unique constraint "barcodes_business_code_key"', /barcode/],
    ['duplicate key value violates unique constraint "categories_business_name_key"', /category/],
    [
      'duplicate key value violates unique constraint "tax_categories_business_name_key"',
      /VAT category/,
    ],
    ['duplicate key value violates unique constraint "branches_business_id_code_key"', /branch/i],
    ['duplicate key value violates unique constraint "something_else_key"', /already in use/],
  ])('words unique violations helpfully without leaking index names (%s)', (message, expected) => {
    const mapped = mapDbError({ code: '23505', message });
    expect(mapped).toBeInstanceOf(ConflictError);
    expect(mapped.message).toMatch(expected);
    expect(mapped.message).not.toMatch(/_key|constraint|business_/);
  });

  it('picks the most specific wording when one index name contains another', () => {
    const mapped = mapDbError({
      code: '23505',
      message: 'unique constraint "tax_categories_business_name_key"',
    });
    expect(mapped.message).toBe('A VAT category with that name already exists');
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

describe('pastTheEnd()', () => {
  it('recognises a page requested beyond the last row and returns the real total', () => {
    expect(
      pastTheEnd({
        code: 'PGRST103',
        message: 'Requested range not satisfiable',
        details: 'An offset of 99998 was requested, but there are only 254 rows.',
      }),
    ).toBe(254);
    expect(
      pastTheEnd({
        code: 'PGRST103',
        message: 'Requested range not satisfiable',
        details: 'An offset of 5 was requested, but there are only 1 rows.',
      }),
    ).toBe(1);
  });

  it('treats an unreadable total as empty rather than guessing', () => {
    expect(pastTheEnd({ code: 'PGRST103', message: 'Requested range not satisfiable' })).toBe(0);
  });

  it('ignores every other error and no error', () => {
    expect(pastTheEnd(null)).toBeNull();
    expect(pastTheEnd({ code: 'RO003', message: 'conflict' })).toBeNull();
    expect(pastTheEnd({ code: '42501', message: 'permission denied' })).toBeNull();
  });
});
