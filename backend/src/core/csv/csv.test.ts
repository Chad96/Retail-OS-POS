import { describe, expect, it } from 'vitest';
import {
  CsvError,
  detectDelimiter,
  neutraliseFormula,
  parseCsv,
  restoreFormula,
  numberCell,
  toCsv,
  toCsvMixed,
} from './csv.js';

describe('parseCsv()', () => {
  it('reads plain rows, with CRLF or LF line ends and a byte-order mark', () => {
    expect(parseCsv('a,b\r\n1,2\r\n').rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('a,b\n1,2').rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('﻿a,b\n1,2\n').rows[0]).toEqual(['a', 'b']);
  });

  it('handles quotes, embedded commas, doubled quotes and line breaks', () => {
    const { rows } = parseCsv('name,note\n"Smith, J","He said ""hi"""\n"two\nlines",x\n');
    expect(rows).toEqual([
      ['name', 'note'],
      ['Smith, J', 'He said "hi"'],
      ['two\nlines', 'x'],
    ]);
  });

  it('keeps empty values and skips fully blank lines', () => {
    const { rows } = parseCsv('a,b,c\n1,,3\n\n\n,,\n');
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['1', '', '3'],
      ['', '', ''],
    ]);
  });

  it('reports the file line each row started on, counting lines inside quotes', () => {
    const { lines } = parseCsv('a\n"x\ny"\n\nz\n');
    expect(lines).toEqual([1, 2, 5]);
  });

  it('detects a semicolon separator, as South African spreadsheets write it', () => {
    expect(detectDelimiter('Name;SKU;Price\nTea;T1;49,99')).toBe(';');
    expect(detectDelimiter('Name,SKU,Price\nTea,T1,49.99')).toBe(',');
    expect(detectDelimiter('"A;B",C;D')).toBe(',');
    const parsed = parseCsv('Name;Price\nTea;49,99\n');
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows[1]).toEqual(['Tea', '49,99']);
  });

  it('refuses malformed quoting instead of guessing', () => {
    expect(() => parseCsv('a,b\n"open,1\n')).toThrow(CsvError);
    expect(() => parseCsv('a,b\nx"y,1\n')).toThrow(CsvError);
    expect(() => parseCsv('a,b\n"x"y,1\n')).toThrow(CsvError);
  });

  it('copes with an empty file', () => {
    expect(parseCsv('').rows).toEqual([]);
    expect(parseCsv('\n\n').rows).toEqual([]);
  });
});

describe('writing', () => {
  it('quotes only what needs it and ends lines with CRLF after a byte-order mark', () => {
    const text = toCsv([
      ['Name', 'Note'],
      ['Tea, rooibos', 'say "hi"'],
      ['plain', ''],
    ]);
    expect(text).toBe('﻿Name,Note\r\n"Tea, rooibos","say ""hi"""\r\nplain,\r\n');
  });

  it('round-trips awkward values through the reader', () => {
    const rows = [
      ['a', 'b'],
      ['x, y', 'line1\nline2'],
      ['"quoted"', ' padded '],
    ];
    expect(parseCsv(toCsv(rows)).rows).toEqual(rows);
    expect(parseCsv(toCsv(rows, ';')).rows).toEqual(rows);
  });

  it('neutralises spreadsheet formulas, and restores them on the way back in', () => {
    for (const evil of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=x']) {
      expect(neutraliseFormula(evil)).toBe(`'${evil}`);
      expect(restoreFormula(neutraliseFormula(evil))).toBe(evil);
    }
    expect(neutraliseFormula('Tea')).toBe('Tea');
    expect(neutraliseFormula('49.99')).toBe('49.99');
    expect(restoreFormula("'quoted but harmless")).toBe("'quoted but harmless");
    expect(toCsv([['=HYPERLINK("x")']])).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe('toCsvMixed (report exports)', () => {
  it('writes number cells as numbers, even negative ones, and neutralises every string', () => {
    const text = toCsvMixed([
      ['Product', 'Units', 'Profit (R)'],
      ['=HYPERLINK("x")', 5, numberCell(-232.61)],
      ['+1 deal', 0, numberCell(0)],
      ['Tea', 3, numberCell(250)],
    ]);
    expect(text).toContain(`"'=HYPERLINK(""x"")",5,-232.61`);
    expect(text).toContain(`'+1 deal,0,0.00`);
    expect(text).toContain('Tea,3,250.00');
    expect(text.startsWith('\ufeff')).toBe(true);
    expect(text.endsWith('\r\n')).toBe(true);
  });

  it('refuses a number cell that is not a finite number', () => {
    expect(() => numberCell(Number.NaN)).toThrow(RangeError);
    expect(() => numberCell(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
