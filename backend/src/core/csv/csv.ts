/**
 * A small, strict CSV reader and writer (RFC 4180 with the quirks of
 * spreadsheets in South Africa: a leading byte-order mark, CRLF line ends, and
 * semicolons as the separator when the decimal separator is a comma).
 */

const BOM = String.fromCharCode(0xfeff);

export type Delimiter = ',' | ';';

export interface ParsedCsv {
  delimiter: Delimiter;
  /** Every row, header included. Fully blank lines are skipped. */
  rows: string[][];
  /** The file line each row started on (1-based), so errors can point at it. */
  lines: number[];
}

export class CsvError extends Error {}

/** Which separator the file uses, judged from its first line (quotes ignored). */
export function detectDelimiter(text: string): Delimiter {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && char === ',') commas++;
    else if (!quoted && char === ';') semicolons++;
  }
  return semicolons > commas ? ';' : ',';
}

export function parseCsv(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);

  const rows: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldWasQuoted = false;
  let line = 1;
  let rowLine = 1;

  const endField = () => {
    row.push(field);
    field = '';
    fieldWasQuoted = false;
  };
  const endRow = () => {
    endField();
    // A line with nothing on it is not a row.
    if (!(row.length === 1 && row[0] === '' && !fieldWasQuoted)) {
      rows.push(row);
      lines.push(rowLine);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        if (char === '\n') line++;
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (field !== '')
        throw new CsvError(`Line ${line}: a quote appears in the middle of a value`);
      quoted = true;
      fieldWasQuoted = true;
    } else if (char === delimiter) {
      endField();
    } else if (char === '\r') {
      if (text[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
    } else if (char === '\n') {
      endRow();
      line++;
      rowLine = line;
    } else {
      if (fieldWasQuoted) {
        throw new CsvError(`Line ${line}: unexpected text after a closing quote`);
      }
      field += char;
    }
  }
  if (quoted) throw new CsvError('The file ends inside a quoted value (a quote is not closed)');
  if (field !== '' || row.length > 0 || fieldWasQuoted) endRow();

  return { delimiter, rows, lines };
}

/**
 * Spreadsheets run text that starts with = + - @ (or a tab / carriage return)
 * as a formula. A leading quote makes them show as plain text instead.
 */
export function neutraliseFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function escapeField(value: string, delimiter: Delimiter): string {
  const safe = neutraliseFormula(value);
  return /["\r\n]/.test(safe) || safe.includes(delimiter) || safe !== safe.trim()
    ? `"${safe.replaceAll('"', '""')}"`
    : safe;
}

/** CRLF line ends and a byte-order mark, so Excel opens it with the right encoding. */
export function toCsv(rows: string[][], delimiter: Delimiter = ','): string {
  return `${BOM}${rows.map((r) => r.map((v) => escapeField(v, delimiter)).join(delimiter)).join('\r\n')}\r\n`;
}

/** Undoes neutraliseFormula, so a file exported and imported again round-trips. */
export function restoreFormula(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}
