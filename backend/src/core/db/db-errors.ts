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
      return new ConflictError('That value is already in use');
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

/** Throws the mapped application error when a Supabase call failed. */
export function throwIfError(error: DbErrorLike | null): void {
  if (error) {
    throw mapDbError(error);
  }
}
