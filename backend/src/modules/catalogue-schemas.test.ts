import { describe, expect, it } from 'vitest';
import { createCategoryBody, updateCategoryBody } from './categories/categories.schema.js';
import {
  addBarcodeBody,
  addVariantBody,
  createProductBody,
  listProductsQuery,
  lookupQuery,
  updateProductBody,
  updateVariantBody,
} from './products/products.schema.js';
import { addRateBody, createTaxCategoryBody } from './tax-categories/tax-categories.schema.js';

const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const validProduct = {
  name: 'Rooibos tea 80s',
  taxCategoryId: uuid,
  sku: 'TEA-080',
  sellingPriceCents: 4999,
};

describe('product schemas', () => {
  it('accepts a minimal product and fills in safe defaults', () => {
    expect(createProductBody.parse(validProduct)).toEqual({
      ...validProduct,
      unit: 'each',
      trackStock: true,
      variantName: '',
      costPriceCents: 0,
      barcodes: [],
    });
  });

  it('trims text and rejects unknown fields (e.g. a smuggled business id)', () => {
    expect(createProductBody.parse({ ...validProduct, name: '  Tea  ' }).name).toBe('Tea');
    expect(() => createProductBody.parse({ ...validProduct, businessId: uuid })).toThrow();
    expect(() => createProductBody.parse({ ...validProduct, business_id: uuid })).toThrow();
  });

  describe('money', () => {
    it.each([
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      10_000_000_000,
      '4999' as unknown as number,
    ])('rejects the price %s', (price) => {
      expect(
        createProductBody.safeParse({ ...validProduct, sellingPriceCents: price }).success,
      ).toBe(false);
      expect(createProductBody.safeParse({ ...validProduct, costPriceCents: price }).success).toBe(
        false,
      );
    });

    it('accepts zero and the largest allowed amount', () => {
      expect(createProductBody.safeParse({ ...validProduct, sellingPriceCents: 0 }).success).toBe(
        true,
      );
      expect(
        createProductBody.safeParse({ ...validProduct, sellingPriceCents: 9_999_999_999 }).success,
      ).toBe(true);
    });
  });

  describe('SKUs and barcodes', () => {
    it.each(['', ' ', 'has space', 'x'.repeat(41), "bad'sku", 'ünï', 'a;b'])(
      'rejects the SKU %j',
      (sku) => {
        expect(createProductBody.safeParse({ ...validProduct, sku }).success).toBe(false);
      },
    );

    it.each(['A', 'TEA-080', 'a.b_c/d-e', 'x'.repeat(40)])('accepts the SKU %j', (sku) => {
      expect(createProductBody.safeParse({ ...validProduct, sku }).success).toBe(true);
    });

    it.each(['ab', 'has space', 'x'.repeat(65), '6001-0000;DROP'])(
      'rejects the barcode %j',
      (code) => {
        expect(addBarcodeBody.safeParse({ code }).success).toBe(false);
        expect(createProductBody.safeParse({ ...validProduct, barcodes: [code] }).success).toBe(
          false,
        );
      },
    );

    it('accepts normal retail barcodes', () => {
      for (const code of ['6001234567890', '012345678905', 'ABC-123_x.9']) {
        expect(addBarcodeBody.safeParse({ code }).success).toBe(true);
      }
    });

    it('rejects duplicate barcodes in one request and more than 20', () => {
      expect(
        createProductBody.safeParse({
          ...validProduct,
          barcodes: ['6001234567890', '6001234567890'],
        }).success,
      ).toBe(false);
      const twentyOne = Array.from(
        { length: 21 },
        (_, i) => `600123456${String(i).padStart(4, '0')}`,
      );
      expect(createProductBody.safeParse({ ...validProduct, barcodes: twentyOne }).success).toBe(
        false,
      );
      expect(
        createProductBody.safeParse({ ...validProduct, barcodes: twentyOne.slice(0, 20) }).success,
      ).toBe(true);
    });
  });

  it('only accepts known units', () => {
    expect(createProductBody.safeParse({ ...validProduct, unit: 'kg' }).success).toBe(true);
    expect(createProductBody.safeParse({ ...validProduct, unit: 'furlong' }).success).toBe(false);
  });

  it('requires a real VAT category id and at least a name', () => {
    expect(
      createProductBody.safeParse({ ...validProduct, taxCategoryId: 'standard' }).success,
    ).toBe(false);
    expect(createProductBody.safeParse({ ...validProduct, name: '   ' }).success).toBe(false);
    expect(createProductBody.safeParse({ ...validProduct, name: 'x'.repeat(161) }).success).toBe(
      false,
    );
  });

  describe('updates', () => {
    it('need at least one field, and allow clearing the category and description', () => {
      expect(() => updateProductBody.parse({})).toThrow();
      expect(updateProductBody.parse({ categoryId: null })).toEqual({ categoryId: null });
      expect(updateProductBody.parse({ description: null })).toEqual({ description: null });
      expect(() => updateVariantBody.parse({})).toThrow();
      expect(updateVariantBody.parse({ sellingPriceCents: 0 })).toEqual({ sellingPriceCents: 0 });
    });

    it('refuse unknown fields', () => {
      expect(() => updateProductBody.parse({ name: 'x', businessId: uuid })).toThrow();
      expect(() => updateVariantBody.parse({ sku: 'A1', productId: uuid })).toThrow();
    });
  });

  it('variants need an SKU and a price', () => {
    expect(addVariantBody.safeParse({ sku: 'A-1' }).success).toBe(false);
    expect(addVariantBody.parse({ sku: 'A-1', sellingPriceCents: 100 })).toMatchObject({
      name: '',
      costPriceCents: 0,
      barcodes: [],
    });
  });
});

describe('product list query', () => {
  it('has sensible defaults and coerces numbers from the query string', () => {
    expect(listProductsQuery.parse({})).toEqual({ status: 'active', page: 1, pageSize: 25 });
    expect(listProductsQuery.parse({ page: '3', pageSize: '50' })).toMatchObject({
      page: 3,
      pageSize: 50,
    });
  });

  it.each([
    { page: '0' },
    { page: '-1' },
    { pageSize: '0' },
    { pageSize: '101' },
    { page: 'x' },
    { status: 'deleted' },
  ])('rejects %j', (query) => {
    expect(listProductsQuery.safeParse(query).success).toBe(false);
  });

  it('keeps search text bounded and rejects unknown parameters', () => {
    expect(listProductsQuery.safeParse({ query: 'x'.repeat(101) }).success).toBe(false);
    expect(listProductsQuery.safeParse({ businessId: uuid }).success).toBe(false);
  });

  it('requires a code for lookups', () => {
    expect(lookupQuery.safeParse({}).success).toBe(false);
    expect(lookupQuery.safeParse({ code: '  ' }).success).toBe(false);
    expect(lookupQuery.parse({ code: ' 6001234567890 ' }).code).toBe('6001234567890');
  });
});

describe('category and VAT schemas', () => {
  it('validate categories', () => {
    expect(createCategoryBody.parse({ name: '  Drinks ' }).name).toBe('Drinks');
    expect(createCategoryBody.safeParse({ name: '' }).success).toBe(false);
    expect(createCategoryBody.safeParse({ name: 'x'.repeat(61) }).success).toBe(false);
    expect(() => updateCategoryBody.parse({})).toThrow();
    expect(updateCategoryBody.parse({ isActive: false })).toEqual({ isActive: false });
  });

  it('accepts VAT rates only as whole basis points between 0 and 10000', () => {
    const base = { name: 'Standard rate', treatment: 'standard' as const };
    expect(createTaxCategoryBody.safeParse({ ...base, rateBps: 1500 }).success).toBe(true);
    for (const rateBps of [-1, 15.5, 10_001, Number.NaN]) {
      expect(createTaxCategoryBody.safeParse({ ...base, rateBps }).success, String(rateBps)).toBe(
        false,
      );
    }
    expect(
      createTaxCategoryBody.safeParse({ ...base, treatment: 'reduced', rateBps: 500 }).success,
    ).toBe(false);
  });

  it('requires real calendar dates for new rates', () => {
    expect(addRateBody.safeParse({ rateBps: 1500, effectiveFrom: '2026-11-22' }).success).toBe(
      true,
    );
    for (const effectiveFrom of ['22/11/2026', '2026-13-01', '2026-02-30x', 'tomorrow', '']) {
      expect(addRateBody.safeParse({ rateBps: 1500, effectiveFrom }).success, effectiveFrom).toBe(
        false,
      );
    }
  });
});
