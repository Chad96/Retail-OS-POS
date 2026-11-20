/**
 * Base class for all expected, handled application errors. Anything thrown
 * that is NOT an AppError is treated as an unexpected failure (logged at
 * error level and returned to the client as a generic 500).
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details?: unknown) {
    super(message, 400, 'VALIDATION_ERROR', details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(message, 403, 'FORBIDDEN');
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404, 'NOT_FOUND');
  }
}

/** A dependency (e.g. the auth service) is temporarily unavailable. Clients may retry. */
export class ServiceUnavailableError extends AppError {
  constructor(message = 'The service is temporarily unavailable. Please try again.') {
    super(message, 503, 'SERVICE_UNAVAILABLE');
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Request conflicts with current state', details?: unknown) {
    super(message, 409, 'CONFLICT', details);
  }
}
