import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { Env } from './config/env.js';
import { createLogger } from './core/logging/logger.js';

const testEnv: Env = {
  NODE_ENV: 'test',
  PORT: 4000,
  LOG_LEVEL: 'error',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  CORS_ORIGIN: 'http://localhost:5173',
  RATE_LIMIT_ENABLED: true,
};

describe('app', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ env: testEnv, logger: createLogger(testEnv) });
  });

  afterAll(async () => {
    await app.close();
  });

  it('responds to GET /health with status ok', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok' });
  });

  it('returns a structured 404 for unknown routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});
