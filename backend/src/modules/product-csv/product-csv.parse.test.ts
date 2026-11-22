import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_ROWS, parseProductCsv } from './product-csv.parse.js';

const HEADER = 'Name,SKU,Variant,Category,VAT category,Unit,Track stock,Price (incl. VAT),Barcodes';

const parse = (...lines: string[]) => parseProductCsv(lines.join('\n'));

function rowsOf(...lines: string[]) {
  const outcome = parse(...lines);
  if (!outcome.ok) throw new Error(`expected a valid file: ${JSON.stringify(outcome)}`);
  return outcome.rows;
}
function problemsOf(...lines: string[]) {
  const outcome = parse(...lines);
  if (outcome.ok) throw new Error('expected problems');
  return outcome;
}

describe('parseProductCsv()', () => {
  it('reads a complete row', () => {
    const [row] = rowsOf(
      HEADER,
      'Rooibos tea 80s,TEA-80,,Drinks,Standard rate,each,yes,49.99,6001;6002X',
    );
    expect(row).toEqual({
      line: 2,
      name: 'Rooibos tea 80s',
      sku: 'TEA-80',
      variantName: '',
      category: 'Drinks',
      vatCategory: 'Standard rate',
      unit: 'each',
      trackStock: true,
      priceCents: 4999,
      costCents: null,
      barcodes: ['6001', '6002X'],
    });
  });

  it('applies sensible defaults for optional columns', () => {
    const [row] = rowsOf('Name,SKU,Price', 'Pen,PEN-1,12');
    expect(row).toMatchObject({
      unit: 'each',
      trackStock: true,
      category: null,
      vatCategory: null,
      variantName: '',
      barcodes: [],
      costCents: null,
      priceCents: 1200,
    });
  });

  it('accepts friendly header names in any order and case', () => {
    const [row] = rowsOf('selling price,PRODUCT NAME,Sku', '"R 1 234,50",Chair,CH-1');
    expect(row).toMatchObject({ name: 'Chair', sku: 'CH-1', priceCents: 123450 });
  });

  it('reads a semicolon file with comma decimals, as South African spreadsheets write it', () => {
    const rows = rowsOf(
      'Name;SKU;Price (incl. VAT);Cost price',
      'Tea;T-1;49,99;30,50',
      'Pen;P-1;12;',
    );
    expect(rows.map((r) => [r.priceCents, r.costCents])).toEqual([
      [4999, 3050],
      [1200, null],
    ]);
  });

  it('reports the real file line, even after blank lines', () => {
    const [first, second] = rowsOf('Name,SKU,Price', 'A,A-1,1', '', 'B,B-1,2');
    expect([first?.line, second?.line]).toEqual([2, 4]);
  });

  it('turns an exported, neutralised formula back into the original text', () => {
    const [row] = rowsOf('Name,SKU,Price', "'=Special,SP-1,5");
    expect(row?.name).toBe('=Special');
  });

  it('says a column is missing or unknown instead of silently ignoring it', () => {
    expect(problemsOf('Name,Price', 'A,1').message).toContain('missing the SKU column');
    expect(problemsOf('Name,SKU', 'A,A-1').message).toContain('Price (incl. VAT)');
    expect(problemsOf('Name,SKU,Prise', 'A,A-1,1').message).toContain(
      'Unknown or repeated column: Prise',
    );
    expect(problemsOf('Name,SKU,Price,price', 'A,A-1,1,2').message).toContain('listed twice');
  });

  it('refuses an empty file or a file with no products', () => {
    expect(parseProductCsv('').ok).toBe(false);
    expect(problemsOf('Name,SKU,Price').message).toContain('no products');
  });

  it('collects every problem with its line, and imports nothing', () => {
    const outcome = problemsOf(
      HEADER,
      ',BAD SKU!,,,,pallet,maybe,12,500,no',
      'Fine,OK-1,,,,each,yes,10,',
      'Dup,ok-1,,,,each,yes,10,',
    );
    expect(outcome.message).toContain('problems found. Nothing was imported.');
    const text = outcome.issues.map((i) => `${i.line}: ${i.message}`).join('\n');
    expect(text).toContain('2: Name is empty');
    expect(text).toContain('2: SKU may only use');
    expect(text).toContain('2: Unit "pallet"');
    expect(text).toContain('2: Track stock "maybe"');
    expect(text).toContain('4: SKU ok-1 is already on line 3');
    // A row with problems is not reported as fine, and a good row is not blamed.
    expect(text).not.toContain('3:');
  });

  it('refuses ambiguous or invalid prices rather than guessing', () => {
    const outcome = problemsOf(
      'Name,SKU,Price',
      'A,A-1,"12,500"',
      'B,B-1,abc',
      'C,C-1,',
      'D,D-1,-5',
    );
    const messages = outcome.issues.map((i) => i.message).join('\n');
    expect(messages).toContain('Price: That amount is unclear');
    expect(messages).toContain('Price: Use numbers only');
    expect(messages).toContain('Price: Enter an amount');
    expect(outcome.issues).toHaveLength(4);
  });

  it('checks barcodes, including repeats across rows', () => {
    const outcome = problemsOf(
      'Name,SKU,Price,Barcodes',
      'A,A-1,1,12',
      'B,B-1,1,123456;123456',
      'C,C-1,1,777777',
      'D,D-1,1,777777',
    );
    const messages = outcome.issues.map((i) => `${i.line}: ${i.message}`).join('\n');
    expect(messages).toContain('2: Barcode "12" must be');
    expect(messages).toContain('3: Barcode 123456 is listed twice in this row');
    expect(messages).toContain('5: Barcode 777777 is already on line 4');
  });

  it('accepts several barcodes separated by semicolons or bars', () => {
    const [row] = rowsOf('Name,SKU,Price,Barcodes', 'A,A-1,1,111111; 222222 |333333');
    expect(row?.barcodes).toEqual(['111111', '222222', '333333']);
  });

  it('limits the size of a file', () => {
    const many = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `P${i},SKU-${i},1`);
    expect(problemsOf('Name,SKU,Price', ...many).message).toContain(`at most ${MAX_IMPORT_ROWS}`);
    expect(rowsOf('Name,SKU,Price', ...many.slice(0, MAX_IMPORT_ROWS))).toHaveLength(
      MAX_IMPORT_ROWS,
    );
  });

  it('caps how many problems it lists', () => {
    const bad = Array.from({ length: 150 }, (_, i) => `,SKU-${i},1`);
    const outcome = problemsOf('Name,SKU,Price', ...bad);
    expect(outcome.issues.length).toBeLessThanOrEqual(101);
    expect(outcome.issues.at(-1)?.message).toContain('more');
  });

  it('reports malformed quoting as a file problem', () => {
    expect(problemsOf('Name,SKU,Price', '"unclosed,A-1,1').message).toContain('quote');
  });

  it('flags a cost column so the caller can check permission', () => {
    const outcome = parse('Name,SKU,Price,Cost price', 'A,A-1,10,5');
    expect(outcome.ok && outcome.hasCostColumn).toBe(true);
    const without = parse('Name,SKU,Price', 'A,A-1,10');
    expect(without.ok && without.hasCostColumn).toBe(false);
  });
});
