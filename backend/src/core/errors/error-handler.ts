import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AppError } from './app-error.js';

interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/**
 * Registers a single centralised error handler so route code never needs to
 * format its own error responses. Known AppError subclasses map to their
 * declared status/code; everything else is logged and hidden from the
 * client behind a generic message to avoid leaking internals.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(
    (error: FastifyError | AppError | ZodError, request: FastifyRequest, reply: FastifyReply) => {
      if (error instanceof AppError) {
        request.log.warn({ err: error, code: error.code }, 'handled application error');
        const body: ErrorResponseBody = {
          error: { code: error.code, message: error.message, details: error.details },
        };
        reply.status(error.statusCode).send(body);
        return;
      }

      if (error instanceof ZodError) {
        request.log.warn({ err: error }, 'request validation failed');
        const body: ErrorResponseBody = {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: error.flatten(),
          },
        };
        reply.status(400).send(body);
        return;
      }

      // Fastify's own schema-validation errors carry a statusCode/validation array.
      const fastifyError = error as FastifyError;
      if (fastifyError.validation) {
        request.log.warn({ err: fastifyError }, 'schema validation failed');
        const body: ErrorResponseBody = {
          error: {
            code: 'VALIDATION_ERROR',
            message: fastifyError.message,
            details: fastifyError.validation,
          },
        };
        reply.status(fastifyError.statusCode ?? 400).send(body);
        return;
      }

      // Other client errors raised by Fastify or its plugins (malformed JSON
      // body, payload too large, rate limit exceeded, unsupported media type).
      // Their statusCode is a deliberate 4xx and their message is safe to show.
      const clientStatus = fastifyError.statusCode;
      if (typeof clientStatus === 'number' && clientStatus >= 400 && clientStatus < 500) {
        request.log.warn({ err: fastifyError }, 'client error');
        const code =
          clientStatus === 429
            ? 'RATE_LIMITED'
            : clientStatus === 413
              ? 'PAYLOAD_TOO_LARGE'
              : 'BAD_REQUEST';
        const body: ErrorResponseBody = { error: { code, message: fastifyError.message } };
        reply.status(clientStatus).send(body);
        return;
      }

      request.log.error({ err: error }, 'unhandled error');
      const body: ErrorResponseBody = {
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' },
      };
      reply.status(500).send(body);
    },
  );

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    const body: ErrorResponseBody = {
      error: { code: 'NOT_FOUND', message: `Route ${request.method} ${request.url} not found` },
    };
    reply.status(404).send(body);
  });
}
