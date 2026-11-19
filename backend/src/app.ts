import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import sensible from '@fastify/sensible';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Env } from './config/env.js';
import { registerErrorHandler } from './core/errors/error-handler.js';
import type { Logger } from './core/logging/logger.js';
import { healthPlugin } from './plugins/health.plugin.js';

interface BuildAppOptions {
  env: Env;
  logger: Logger;
}

/**
 * Builds and fully configures the Fastify instance without starting the
 * listener. Kept separate from server.ts so integration tests can build an
 * app instance via `app.inject()` without binding a real port.
 */
export async function buildApp({ env, logger }: BuildAppOptions): Promise<FastifyInstance> {
  // Widened to the default `FastifyServerOptions` (Logger = FastifyBaseLogger)
  // via this explicit annotation, rather than letting Fastify's generic be
  // inferred from our concrete pino instance - otherwise the resulting
  // FastifyInstance type is incompatible with plain `FastifyInstance`
  // everywhere else in the codebase (registerErrorHandler, return type, etc).
  const fastifyOptions: FastifyServerOptions = { loggerInstance: logger };
  const app = Fastify(fastifyOptions);

  await app.register(helmet);
  await app.register(cors, { origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()) });
  await app.register(sensible);

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'RetailOS POS API',
        description: 'Backend API for the RetailOS POS platform.',
        version: '0.1.0',
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  registerErrorHandler(app);

  await app.register(healthPlugin);

  return app;
}
