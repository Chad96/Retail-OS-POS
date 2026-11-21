import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv } from '../../src/core/csv/csv.js';
import {
  buildTestApp,
  createTestUser,
  getLocalSupabase,
  serviceClient,
  type LocalSupabase,
  type TestUser,
} from './helpers/local-supabase.js';

describe('product CSV export and import', () => {
  let local: LocalSupabase;
  let app: FastifyInstance;
  let service: SupabaseClient;

  let owner: TestUser;
  let cashier: TestUser;
  let rival: TestUser;
  let businessA: string;
  let businessB: string;
  let taxStandard: string;
  let seq = 0;

  const unique = (prefix: string) => `${prefix}${++seq}${Math.random().toString(36).slice(2, 6)}`;
  const sku = () => unique('CSV-').toUpperCase();
  const code = () => String(Math.floor(1e9 + Math.random() * 9e9));

  async function call(
    method: 'GET' | 'POST',
    url: string,
    o: { token?: string; business?: string; body?: unknown; csv?: string } = {},
  ) {
    const headers: Record<string, string> = {};
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.business) headers['x-business-id'] = o.business;
    if (o.csv !== undefined) headers['content-type'] = 'text/csv';
    const response = await app.inject({
      method,
      url,
      headers,
      ...(o.csv !== undefined
        ? { payload: o.csv }
        : o.body !== undefined
          ? { payload: o.body as object }
          : {}),
    });
    const isJson = response.headers['content-type']?.toString().includes('application/json');
    return {
      status: response.statusCode,
      text: response.body,
      headers: response.headers,
      json: (isJson && response.body ? JSON.parse(response.body) : undefined) as any,
    };
  }

  const asOwner = (method: 'GET' | 'POST', url: string, csv?: string, body?: unknown) =>
    call(method, url, { token: owner.token, business: businessA, csv, body });
  const importAs = (
    csv: string,
    query = '',
    who: { token: string; business: string } = { token: owner.token, business: businessA },
  ) => call('POST', `/v1/products/import${query}`, { ...who, csv });

  const countProducts = async (business = businessA) =>
    (
      await service
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', business)
    ).count ?? 0;

  async function join(user: TestUser, roleKey: string) {
    const roles = await asOwner('GET', '/v1/roles');
    const role = roles.json.find((r: any) => r.key === roleKey);
    const invite = await call('POST', '/v1/invitations', {
      token: owner.token,
      business: businessA,
      body: { email: user.email, roleId: role.id, allBranches: true },
    });
    expect(invite.status).toBe(201);
    const accept = await call('POST', '/v1/invitations/accept', {
      token: user.token,
      body: { token: invite.json.token },
    });
    expect(accept.status).toBe(200);
  }

  const HEADER =
    'Name,SKU,Variant,Category,VAT category,Unit,Track stock,Price (incl. VAT),Cost price,Barcodes';

  beforeAll(async () => {
    local = getLocalSupabase();
    service = serviceClient(local);
    app = await buildTestApp(local);
    [owner, cashier, rival] = await Promise.all([
      createTestUser(local, 'csv-owner'),
      createTestUser(local, 'csv-cashier'),
      createTestUser(local, 'csv-rival'),
    ]);
    const a = await call('POST', '/v1/businesses', {
      token: owner.token,
      body: { name: 'CSV Co', branchName: 'Main', branchCode: 'MAIN' },
    });
    const b = await call('POST', '/v1/businesses', {
      token: rival.token,
      body: { name: 'CSV Rival', branchName: 'Main', branchCode: 'MAIN' },
    });
    businessA = a.json.businessId;
    businessB = b.json.businessId;
    await join(cashier, 'cashier');
    taxStandard = (await asOwner('GET', '/v1/tax-categories')).json.find(
      (t: any) => t.treatment === 'standard',
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('importing', () => {
    it('creates products with categories, VAT categories, barcodes and costs', async () => {
      const s1 = sku();
      const s2 = sku();
      const c1 = code();
      const category = unique('Drinks');
      const file = [
        HEADER,
        `Rooibos tea 80s,${s1},,${category},Standard rate,each,yes,"49,99","30,00",${c1}`,
        `Maize meal 5kg,${s2},,${category},Zero-rated,pack,no,69.99,,`,
      ].join('\r\n');

      const res = await importAs(file);
      expect(res.status, res.text).toBe(200);
      expect(res.json).toEqual({
        created: 2,
        updated: 0,
        skipped: 0,
        categoriesCreated: 1,
        dryRun: false,
      });

      const list = await asOwner('GET', `/v1/products?query=${s1}`);
      const tea = list.json.items[0];
      expect(tea).toMatchObject({
        name: 'Rooibos tea 80s',
        category: { name: category },
        taxCategory: { name: 'Standard rate' },
        unit: 'each',
        trackStock: true,
      });
      const detail = await asOwner('GET', `/v1/products/${tea.id}`);
      expect(detail.json.variants[0]).toMatchObject({
        sku: s1,
        sellingPriceCents: 4999,
        costPriceCents: 3000,
        barcodes: [{ code: c1 }],
      });

      const meal = (await asOwner('GET', `/v1/products?query=${s2}`)).json.items[0];
      expect(meal).toMatchObject({
        taxCategory: { name: 'Zero-rated' },
        unit: 'pack',
        trackStock: false,
      });

      const audit = await service
        .from('audit_log')
        .select('action, metadata')
        .eq('business_id', businessA)
        .eq('action', 'products.imported');
      expect(audit.data?.length).toBeGreaterThan(0);
    });

    it('previews exactly what would happen and writes nothing', async () => {
      const before = await countProducts();
      const category = unique('Preview');
      const file = [HEADER, `Previewed,${sku()},,${category},,each,yes,10,,`].join('\n');

      const res = await importAs(file, '?dryRun=true');
      expect(res.status, res.text).toBe(200);
      expect(res.json).toEqual({
        created: 1,
        updated: 0,
        skipped: 0,
        categoriesCreated: 1,
        dryRun: true,
      });
      expect(await countProducts()).toBe(before);
      const cats = await service
        .from('categories')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', businessA)
        .eq('name', category);
      expect(cats.count).toBe(0); // even the new category was rolled back

      // The same file then imports for real, with the same result.
      const real = await importAs(file);
      expect(real.json).toMatchObject({ created: 1, categoriesCreated: 1, dryRun: false });
      expect(await countProducts()).toBe(before + 1);
    });

    it('updates products that share a SKU, keeping their barcodes', async () => {
      const s = sku();
      const keep = code();
      await importAs([HEADER, `Old name,${s},Small,,,each,yes,10,4,${keep}`].join('\n'));

      const category = unique('Moved');
      const extra = code();
      const res = await importAs(
        [HEADER, `New name,${s},Large,${category},Zero-rated,kg,no,"25,50","12,25",${extra}`].join(
          '\n',
        ),
      );
      expect(res.json).toMatchObject({ created: 0, updated: 1, skipped: 0 });

      const product = (await asOwner('GET', `/v1/products?query=${s}`)).json.items[0];
      expect(product).toMatchObject({
        name: 'New name',
        category: { name: category },
        taxCategory: { name: 'Zero-rated' },
        unit: 'kg',
        trackStock: false,
      });
      const variant = (await asOwner('GET', `/v1/products/${product.id}`)).json.variants[0];
      expect(variant).toMatchObject({
        name: 'Large',
        sellingPriceCents: 2550,
        costPriceCents: 1225,
      });
      expect(variant.barcodes.map((b: any) => b.code).sort()).toEqual([keep, extra].sort());
    });

    it('can leave existing products alone and only add new ones', async () => {
      const existing = sku();
      await importAs([HEADER, `Stay as is,${existing},,,,each,yes,10,,`].join('\n'));
      const res = await importAs(
        [
          HEADER,
          `Changed?,${existing},,,,each,yes,99,,`,
          `Brand new,${sku()},,,,each,yes,5,,`,
        ].join('\n'),
        '?updateExisting=false',
      );
      expect(res.json).toMatchObject({ created: 1, updated: 0, skipped: 1 });
      const product = (await asOwner('GET', `/v1/products?query=${existing}`)).json.items[0];
      expect(product.name).toBe('Stay as is');
      expect(product.defaultVariant.sellingPriceCents).toBe(1000);
    });

    it('imports nothing when any row is refused by the database, naming the row', async () => {
      const taken = code();
      await importAs([HEADER, `Holder,${sku()},,,,each,yes,10,,${taken}`].join('\n'));
      const before = await countProducts();
      const goodSku = sku();

      const res = await importAs(
        [
          HEADER,
          `Good one,${goodSku},,,,each,yes,10,,`,
          `Clashes,${sku()},,,,each,yes,10,,${taken}`,
        ].join('\n'),
      );
      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain('Row 3');
      expect(res.json.error.message).toContain('barcode');
      expect(await countProducts()).toBe(before);
      expect((await asOwner('GET', `/v1/products?query=${goodSku}`)).json.items).toEqual([]);
    });

    it('refuses an unknown or archived category and VAT category, naming the row', async () => {
      const unknownVat = await importAs(
        [HEADER, `A,${sku()},,,Reduced rate,each,yes,10,,`].join('\n'),
      );
      expect(unknownVat.status).toBe(400);
      expect(unknownVat.json.error.message).toContain('Row 2');
      expect(unknownVat.json.error.message).toContain('Unknown VAT category');

      const archived = unique('Archived');
      const made = await asOwner('POST', '/v1/categories', undefined, { name: archived });
      await service.from('categories').update({ is_active: false }).eq('id', made.json.id);
      const res = await importAs([HEADER, `A,${sku()},,${archived},,each,yes,10,,`].join('\n'));
      expect(res.status).toBe(409);
      expect(res.json.error.message).toContain('archived');
    });

    it('lists every problem in a bad file, with its line, and imports nothing', async () => {
      const before = await countProducts();
      const res = await importAs(
        [HEADER, ',BAD SKU!,,,,pallet,maybe,"12,500",,12', `Fine,${sku()},,,,each,yes,10,,`].join(
          '\n',
        ),
      );
      expect(res.status).toBe(400);
      expect(res.json.error.message).toContain('Nothing was imported');
      const rows = res.json.error.details.rows as Array<{ line: number; message: string }>;
      expect(rows.every((r) => r.line === 2)).toBe(true);
      const messages = rows.map((r) => r.message).join('\n');
      expect(messages).toContain('Name is empty');
      expect(messages).toContain('Unit "pallet"');
      expect(messages).toContain('Price: That amount is unclear');
      expect(await countProducts()).toBe(before);
    });

    it('limits file size and type', async () => {
      const huge = `${HEADER}\n${'x'.repeat(2 * 1024 * 1024 + 10)}`;
      expect((await importAs(huge)).status).toBe(413);
      const json = await call('POST', '/v1/products/import', {
        token: owner.token,
        business: businessA,
        body: { csv: 'x' },
      });
      expect(json.status).toBe(400);
    });

    it('refuses a file with no header, or only a header', async () => {
      expect((await importAs('')).status).toBe(400);
      expect((await importAs('Name,SKU,Price')).status).toBe(400);
    });

    it('is only for people who can manage products, and needs a token', async () => {
      const file = [HEADER, `A,${sku()},,,,each,yes,10,,`].join('\n');
      const asCashier = await importAs(file, '', { token: cashier.token, business: businessA });
      expect(asCashier.status).toBe(403);
      expect(
        (await call('POST', '/v1/products/import', { business: businessA, csv: file })).status,
      ).toBe(401);
    });

    it('keeps businesses apart: the same SKU may exist in both, and one cannot touch the other', async () => {
      const shared = sku();
      await importAs([HEADER, `Mine,${shared},,,,each,yes,10,,`].join('\n'));
      const theirs = await importAs([HEADER, `Theirs,${shared},,,,each,yes,77,,`].join('\n'), '', {
        token: rival.token,
        business: businessB,
      });
      expect(theirs.json).toMatchObject({ created: 1, updated: 0 });

      const mine = (await asOwner('GET', `/v1/products?query=${shared}`)).json.items[0];
      expect(mine.name).toBe('Mine');
      expect(mine.defaultVariant.sellingPriceCents).toBe(1000);
      const header = await importAs([HEADER, `X,${sku()},,,,each,yes,1,,`].join('\n'), '', {
        token: rival.token,
        business: businessA,
      });
      expect(header.status).toBe(403);
    });
  });

  describe('exporting', () => {
    it('downloads every variant as a CSV that Excel opens correctly', async () => {
      const s = sku();
      const c = code();
      await importAs([HEADER, `Export me,${s},500 ml,,,each,yes,"49,99","30,00",${c}`].join('\n'));

      const res = await asOwner('GET', '/v1/products/export');
      expect(res.status, res.text).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toMatch(
        /attachment; filename="products-\d{4}-\d{2}-\d{2}\.csv"/,
      );
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text.charCodeAt(0)).toBe(0xfeff);

      const { rows } = parseCsv(res.text);
      expect(rows[0]).toEqual([
        'Name',
        'SKU',
        'Variant',
        'Category',
        'VAT category',
        'Unit',
        'Track stock',
        'Price (incl. VAT)',
        'Cost price',
        'Barcodes',
      ]);
      const mine = rows.find((r) => r[1] === s);
      expect(mine).toEqual([
        'Export me',
        s,
        '500 ml',
        '',
        'Standard rate',
        'each',
        'yes',
        '49.99',
        '30.00',
        c,
      ]);
    });

    it('leaves out cost prices for people who may not see them', async () => {
      const s = sku();
      await importAs([HEADER, `Secret cost,${s},,,,each,yes,10,"87,65",`].join('\n'));
      const res = await call('GET', '/v1/products/export', {
        token: cashier.token,
        business: businessA,
      });
      expect(res.status).toBe(200);
      const { rows } = parseCsv(res.text);
      expect(rows[0]).not.toContain('Cost price');
      expect(rows.find((r) => r[1] === s)).toBeTruthy();
      expect(res.text).not.toContain('87.65');
    });

    it('neutralises spreadsheet formulas, and a re-import restores the text', async () => {
      const s = sku();
      await importAs(
        [
          HEADER,
          `'=HYPERLINK("http://evil.example"),${s},,,,each,yes,10,,`.replace(
            '\'=HYPERLINK("http://evil.example")',
            '"\'=HYPERLINK(""http://evil.example"")"',
          ),
        ].join('\n'),
      );
      const stored = (await asOwner('GET', `/v1/products?query=${s}`)).json.items[0];
      expect(stored.name).toBe('=HYPERLINK("http://evil.example")');

      const res = await asOwner('GET', '/v1/products/export');
      const row = parseCsv(res.text).rows.find((r) => r[1] === s);
      expect(row?.[0]).toBe(`'=HYPERLINK("http://evil.example")`); // inert in a spreadsheet
    });

    it('round-trips: exporting then importing the same file changes nothing', async () => {
      await importAs(
        [HEADER, `Round trip,${sku()},,${unique('Trip')},,each,yes,"19,95","9,00",${code()}`].join(
          '\n',
        ),
      );
      const before = await asOwner('GET', '/v1/products/export');
      const preview = await importAs(before.text, '?dryRun=true');
      expect(preview.status, preview.text).toBe(200);
      expect(preview.json.created).toBe(0);
      expect(preview.json.updated).toBeGreaterThan(0);

      const applied = await importAs(before.text);
      expect(applied.status, applied.text).toBe(200);
      const after = await asOwner('GET', '/v1/products/export');
      expect(after.text).toBe(before.text);
    });

    it('filters by status and category', async () => {
      const category = unique('Filter');
      const inCat = sku();
      const archivedSku = sku();
      await importAs(
        [
          HEADER,
          `In category,${inCat},,${category},,each,yes,1,,`,
          `To archive,${archivedSku},,,,each,yes,1,,`,
        ].join('\n'),
      );
      const archived = (await asOwner('GET', `/v1/products?query=${archivedSku}`)).json.items[0];
      await service.from('products').update({ is_active: false }).eq('id', archived.id);
      const categoryId = (await asOwner('GET', '/v1/categories')).json.find(
        (c: any) => c.name === category,
      ).id;

      const active = parseCsv((await asOwner('GET', '/v1/products/export')).text).rows;
      expect(active.some((r) => r[1] === archivedSku)).toBe(false);
      const onlyArchived = parseCsv(
        (await asOwner('GET', '/v1/products/export?status=archived')).text,
      ).rows;
      expect(onlyArchived.some((r) => r[1] === archivedSku)).toBe(true);
      const byCategory = parseCsv(
        (await asOwner('GET', `/v1/products/export?categoryId=${categoryId}`)).text,
      ).rows;
      expect(byCategory.slice(1).map((r) => r[1])).toEqual([inCat]);
      expect((await asOwner('GET', '/v1/products/export?status=weird')).status).toBe(400);
    });

    it('never includes another business, and needs a token', async () => {
      const theirSku = sku();
      await importAs([HEADER, `Not yours,${theirSku},,,,each,yes,1,,`].join('\n'), '', {
        token: rival.token,
        business: businessB,
      });
      const mine = await asOwner('GET', '/v1/products/export');
      expect(mine.text).not.toContain(theirSku);
      expect((await call('GET', '/v1/products/export', { business: businessA })).status).toBe(401);
      expect(taxStandard).toBeTruthy();
    });
  });
});
