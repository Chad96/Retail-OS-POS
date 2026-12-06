import {
  type AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../errors/app-error.js';

/** The subset of PostgREST / Postgres error fields we rely on. */
export interface DbErrorLike {
  code?: string;
  message?: string;
}

/**
 * Translates database errors into application errors.
 *
 * The SQL functions in supabase/migrations raise custom SQLSTATEs whose
 * messages are written to be shown to users:
 *   RO001 forbidden, RO002 not found, RO003 conflict, RO004 invalid request.
 * Standard constraint violations are mapped to generic, safe messages.
 * Anything else is returned as a plain Error so the central handler logs it
 * and replies with a generic 500 (no internals leak to the client).
 */
export function mapDbError(error: DbErrorLike): AppError | Error {
  switch (error.code) {
    case 'RO001':
      return new ForbiddenError(error.message);
    case 'RO002':
      return new NotFoundError(error.message);
    case 'RO003':
      return new ConflictError(error.message);
    case 'RO004':
      return new ValidationError(error.message);
    case '23505':
      return new ConflictError(friendlyUniqueMessage(error.message));
    case '23514':
    case '22001':
    case '22P02':
      return new ValidationError('One of the submitted values is not valid');
    case '23503':
      return new ValidationError('A referenced record does not exist');
    default:
      return new Error(
        `Database error${error.code ? ` (${error.code})` : ''}: ${error.message ?? 'unknown'}`,
      );
  }
}

/**
 * Turns a unique-index violation into a message users can act on. Only the
 * (internal) index name is read, to choose the wording; it is never shown.
 * Order matters: more specific names must come before the ones they contain.
 */
const UNIQUE_MESSAGES: Array<[indexName: string, message: string]> = [
  ['product_variants_business_sku', 'That SKU is already used by another item'],
  ['barcodes_business_code', 'That barcode is already assigned to another item'],
  ['tax_categories_business_name', 'A VAT category with that name already exists'],
  ['categories_business_name', 'A category with that name already exists'],
  ['branches_business_id_code', 'Another branch already uses this code'],
  ['customers_phone_key', 'Another customer already has that phone number'],
];

export function friendlyUniqueMessage(databaseMessage: string | undefined): string {
  const text = databaseMessage ?? '';
  for (const [indexName, message] of UNIQUE_MESSAGES) {
    if (text.includes(indexName)) return message;
  }
  return 'That value is already in use';
}

/**
 * PostgREST answers a request for a page beyond the last row with an error
 * (416, PGRST103) instead of an empty page. A list should simply be empty
 * there, so this recognises that case and returns the real total, or null when
 * the error is anything else.
 */
export function pastTheEnd(
  error: (DbErrorLike & { details?: string | null }) | null,
): number | null {
  if (!error || error.code !== 'PGRST103') return null;
  const match = /only (\d+) rows?/.exec(`${error.details ?? ''} ${error.message ?? ''}`);
  return match ? Number(match[1]) : 0;
}

/** Throws the mapped application error when a Supabase call failed. */
export function throwIfError(error: DbErrorLike | null): void {
  if (error) {
    throw mapDbError(error);
  }
}
