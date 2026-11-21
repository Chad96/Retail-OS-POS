import { describe, expect, it, vi } from 'vitest';
import {
  MIN_PASSWORD_LENGTH,
  applyValidation,
  validateBranchCode,
  validateEmail,
  validateNewPassword,
  validateBarcode,
  validateOptionalVat,
  validateSku,
  validateText,
} from './validators.js';

describe('validators', () => {
  it('validates emails', () => {
    expect(validateEmail('')).toMatch(/Enter/);
    expect(validateEmail('   ')).toMatch(/Enter/);
    expect(validateEmail('not-an-email')).toMatch(/valid/);
    expect(validateEmail('a@b')).toMatch(/valid/);
    expect(validateEmail('has space@example.com')).toMatch(/valid/);
    expect(validateEmail(` ${'a'.repeat(250)}@x.co `)).toMatch(/valid/);
    expect(validateEmail('  person@example.co.za  ')).toBeNull();
  });

  it('enforces the minimum password length used by the backend config', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8);
    expect(validateNewPassword('')).toMatch(/Choose/);
    expect(validateNewPassword('short')).toMatch(/at least 8/);
    expect(validateNewPassword('12345678')).toBeNull();
  });

  it('validates text with trimming and length limits', () => {
    expect(validateText('   ', 'your name')).toBe('Enter your name.');
    expect(validateText('A', 'your name', { min: 2 })).toMatch(/at least 2/);
    expect(validateText('x'.repeat(121), 'your name')).toMatch(/at most 120/);
    expect(validateText('  Ab  ', 'your name', { min: 2 })).toBeNull();
  });

  it('validates branch codes the same way the database does', () => {
    for (const bad of ['', 'A', 'has space', 'x'.repeat(13), "no'quotes", 'ünï']) {
      expect(validateBranchCode(bad), bad).not.toBeNull();
    }
    for (const good of ['MAIN', 'jhb-01', 'AB', 'A1-B2-C3-D4-5']) {
      expect(validateBranchCode(good.slice(0, 12)), good).toBeNull();
    }
  });

  it('validates SKUs the same way the database does', () => {
    for (const bad of ['', '   ', 'has space', 'x'.repeat(41), "bad'sku", 'a;b']) {
      expect(validateSku(bad), JSON.stringify(bad)).not.toBeNull();
    }
    for (const good of ['A', 'TEA-080', ' a.b_c/d-e ', 'x'.repeat(40)]) {
      expect(validateSku(good), good).toBeNull();
    }
  });

  it('treats barcodes as optional but format-checked', () => {
    expect(validateBarcode('')).toBeNull();
    expect(validateBarcode('   ')).toBeNull();
    expect(validateBarcode('6001234567890')).toBeNull();
    for (const bad of ['ab', 'has space', 'x'.repeat(65), '6001;DROP']) {
      expect(validateBarcode(bad), bad).not.toBeNull();
    }
  });

  it('treats the VAT number as optional but length-checked', () => {
    expect(validateOptionalVat('')).toBeNull();
    expect(validateOptionalVat('   ')).toBeNull();
    expect(validateOptionalVat('123')).toMatch(/4-20/);
    expect(validateOptionalVat('4123456789')).toBeNull();
  });
});

describe('applyValidation()', () => {
  it('marks every field, focuses the first invalid one and reports failure', () => {
    const a = { error: null, setError: vi.fn(), focus: vi.fn() };
    const b = { error: 'Bad b', setError: vi.fn(), focus: vi.fn() };
    const c = { error: 'Bad c', setError: vi.fn(), focus: vi.fn() };

    expect(applyValidation([a, b, c])).toBe(false);
    expect(a.setError).toHaveBeenCalledWith(null);
    expect(b.setError).toHaveBeenCalledWith('Bad b');
    expect(c.setError).toHaveBeenCalledWith('Bad c');
    expect(b.focus).toHaveBeenCalledOnce();
    expect(c.focus).not.toHaveBeenCalled();
  });

  it('returns true and focuses nothing when all fields are valid', () => {
    const a = { error: null, setError: vi.fn(), focus: vi.fn() };
    expect(applyValidation([a])).toBe(true);
    expect(a.focus).not.toHaveBeenCalled();
  });
});
