import { CsvError, parseCsv, restoreFormula } from '../../core/csv/csv.js';
import { parseMoneyText } from '../../core/money/parse.js';

/** Limits that keep one import small enough to preview and apply safely. */
export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_REPORTED_ERRORS = 100;

export const UNITS = ['each', 'kg', 'g', 'l', 'ml', 'm', 'box', 'pack'] as const;

/** One validated row, in the shape the database function expects. */
export interface ImportRow {
  /** The line of the file this row came from, so a database error can point at it. */
  line: number;
  name: string;
  sku: string;
  variantName: string;
  category: string | null;
  vatCategory: string | null;
  unit: (typeof UNITS)[number];
  trackStock: boolean;
  priceCents: number;
  costCents: number | null;
  barcodes: string[];
}

export interface RowIssue {
  line: number;
  message: string;
}

export type ParseOutcome =
  | { ok: true; rows: ImportRow[]; hasCostColumn: boolean }
  | { ok: false; message: string; issues: RowIssue[] };

type Field =
  | 'name'
  | 'sku'
  | 'variantName'
  | 'category'
  | 'vatCategory'
  | 'unit'
  | 'trackStock'
  | 'price'
  | 'cost'
  | 'barcodes';

/** Header names people may use, after lower-casing and removing spaces and punctuation. */
const HEADER_ALIASES: Record<string, Field> = {
  name: 'name',
  productname: 'name',
  product: 'name',
  sku: 'sku',
  variant: 'variantName',
  variantname: 'variantName',
  category: 'category',
  vat: 'vatCategory',
  vatcategory: 'vatCategory',
  unit: 'unit',
  soldby: 'unit',
  trackstock: 'trackStock',
  price: 'price',
  priceinclvat: 'price',
  sellingprice: 'price',
  sellingpriceinclvat: 'price',
  cost: 'cost',
  costprice: 'cost',
  barcode: 'barcodes',
  barcodes: 'barcodes',
};

const REQUIRED: Array<[Field, string]> = [
  ['name', 'Name'],
  ['sku', 'SKU'],
  ['price', 'Price (incl. VAT)'],
];

const SKU_PATTERN = /^[A-Za-z0-9._/-]{1,40}$/;
const BARCODE_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
const normaliseHeader = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

function fail(message: string, issues: RowIssue[] = []): ParseOutcome {
  return { ok: false, message, issues };
}

function parseYesNo(value: string): boolean | null {
  const v = value.trim().toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(v)) return true;
  if (['no', 'n', 'false', '0'].includes(v)) return false;
  return null;
}

/**
 * Reads and checks a whole product file. Every problem is collected (with the
 * line it is on) so a person can fix the file in one go; nothing here touches
 * the database.
 */
export function parseProductCsv(text: string): ParseOutcome {
  let parsed;
  try {
    parsed = parseCsv(text);
  } catch (error) {
    return fail(error instanceof CsvError ? error.message : 'The file could not be read as CSV');
  }
  const [header, ...body] = parsed.rows;
  if (!header) return fail('The file is empty. It needs a header row and at least one product.');

  // ---- Header ---------------------------------------------------------------
  const columnOf = new Map<Field, number>();
  const unknown: string[] = [];
  header.forEach((raw, index) => {
    const label = raw.trim();
    if (label === '') return;
    const field = HEADER_ALIASES[normaliseHeader(label)];
    if (!field) unknown.push(label);
    else if (columnOf.has(field)) unknown.push(`${label} (listed twice)`);
    else columnOf.set(field, index);
  });
  if (unknown.length > 0) {
    return fail(
      `Unknown or repeated column${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}. Use the headings from an exported file.`,
    );
  }
  const missing = REQUIRED.filter(([field]) => !columnOf.has(field)).map(([, label]) => label);
  if (missing.length > 0) {
    return fail(
      `The file is missing the ${missing.join(', ')} column${missing.length === 1 ? '' : 's'}.`,
    );
  }
  if (body.length === 0) return fail('The file has a header but no products.');
  if (body.length > MAX_IMPORT_ROWS) {
    return fail(
      `The file has ${body.length} products. Import at most ${MAX_IMPORT_ROWS} at a time.`,
    );
  }

  // ---- Rows -----------------------------------------------------------------
  const issues: RowIssue[] = [];
  const rows: ImportRow[] = [];
  const seenSku = new Map<string, number>();
  const seenBarcode = new Map<string, number>();
  const cell = (row: string[], field: Field): string => {
    const index = columnOf.get(field);
    return index === undefined ? '' : restoreFormula((row[index] ?? '').trim());
  };

  body.forEach((row, index) => {
    const line = parsed.lines[index + 1] ?? index + 2;
    const problems: string[] = [];

    if (row.length > header.length) problems.push('has more values than the header has columns');

    const name = cell(row, 'name');
    if (name === '') problems.push('Name is empty');
    else if (name.length > 160) problems.push('Name is longer than 160 characters');

    const sku = cell(row, 'sku');
    if (sku === '') problems.push('SKU is empty');
    else if (!SKU_PATTERN.test(sku)) {
      problems.push('SKU may only use letters, numbers and . _ / - (up to 40 characters)');
    } else {
      const earlier = seenSku.get(sku.toLowerCase());
      if (earlier !== undefined) problems.push(`SKU ${sku} is already on line ${earlier}`);
      else seenSku.set(sku.toLowerCase(), line);
    }

    const variantName = cell(row, 'variantName');
    if (variantName.length > 80) problems.push('Variant is longer than 80 characters');
    const category = cell(row, 'category');
    if (category.length > 60) problems.push('Category is longer than 60 characters');
    const vatCategory = cell(row, 'vatCategory');
    if (vatCategory.length > 60) problems.push('VAT category is longer than 60 characters');

    const unitText = cell(row, 'unit').toLowerCase();
    const unit =
      unitText === '' ? 'each' : (UNITS as readonly string[]).find((u) => u === unitText);
    if (!unit) problems.push(`Unit "${cell(row, 'unit')}" is not one of ${UNITS.join(', ')}`);

    const trackText = cell(row, 'trackStock');
    const trackStock = trackText === '' ? true : parseYesNo(trackText);
    if (trackStock === null) problems.push(`Track stock "${trackText}" should be yes or no`);

    const price = parseMoneyText(cell(row, 'price'));
    if (!price.ok) problems.push(`Price: ${price.message}`);

    let costCents: number | null = null;
    const costText = cell(row, 'cost');
    if (costText !== '') {
      const cost = parseMoneyText(costText);
      if (!cost.ok) problems.push(`Cost price: ${cost.message}`);
      else costCents = cost.cents;
    }

    const barcodes: string[] = [];
    for (const code of cell(row, 'barcodes')
      .split(/[;|]/)
      .map((c) => c.trim())
      .filter((c) => c !== '')) {
      if (!BARCODE_PATTERN.test(code)) {
        problems.push(`Barcode "${code}" must be 3-64 letters, numbers or . _ -`);
      } else if (barcodes.includes(code)) {
        problems.push(`Barcode ${code} is listed twice in this row`);
      } else {
        const earlier = seenBarcode.get(code);
        if (earlier !== undefined) problems.push(`Barcode ${code} is already on line ${earlier}`);
        else seenBarcode.set(code, line);
        barcodes.push(code);
      }
    }
    if (barcodes.length > 20) problems.push('A product can have at most 20 barcodes');

    if (problems.length > 0) {
      for (const message of problems) issues.push({ line, message });
      return;
    }
    rows.push({
      line,
      name,
      sku,
      variantName,
      category: category || null,
      vatCategory: vatCategory || null,
      unit: unit as ImportRow['unit'],
      trackStock: trackStock as boolean,
      priceCents: (price as { cents: number }).cents,
      costCents,
      barcodes,
    });
  });

  if (issues.length > 0) {
    const shown = issues.slice(0, MAX_REPORTED_ERRORS);
    const extra = issues.length - shown.length;
    return fail(
      `${issues.length} ${issues.length === 1 ? 'problem' : 'problems'} found. Nothing was imported.`,
      extra > 0
        ? [...shown, { line: 0, message: `...and ${extra} more. Fix these and try again.` }]
        : shown,
    );
  }
  return { ok: true, rows, hasCostColumn: columnOf.has('cost') };
}
