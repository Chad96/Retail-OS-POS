import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { Env } from './config/env.js';
import type { DatabaseAccess } from './core/context.js';
import { ServiceUnavailableError } from './core/errors/app-error.js';
import { createLogger } from './core/logging/logger.js';

const env: Env = {
  NODE_ENV: 'test',
  PORT: 4000,
  LOG_LEVEL: 'fatal',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  CORS_ORIGIN: 'http://localhost:5173',
  RATE_LIMIT_ENABLED: true,
};

/**
 * No real database: these tests cover everything that must be decided BEFORE
 * any query runs (authentication, header and body validation, error shapes,
 * rate limiting). Anything touching the database is in tests/integration.
 */
const fakeDb: DatabaseAccess = {
  service: {} as SupabaseClient,
  forUser: () => ({}) as SupabaseClient,
  verifyAccessToken: async (token) =>
    token === 'valid' ? { id: 'user-1', email: 'a@b.test' } : null,
};

const auth = { authorization: 'Bearer valid' };

describe('HTTP edge behaviour (no database)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ env, logger: createLogger(env), db: fakeDb, rateLimit: false });
  });
  afterAll(async () => {
    await app.close();
  });

  describe('authentication', () => {
    it.each([
      ['no header', {}],
      ['wrong scheme', { authorization: 'Basic abc' }],
      ['unknown token', { authorization: 'Bearer nope' }],
      ['empty bearer', { authorization: 'Bearer ' }],
    ])('rejects %s with 401', async (_label, headers) => {
      const res = await app.inject({ method: 'GET', url: '/v1/me', headers });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    });

    it('answers 503, never 401, when the auth service is down (so clients do not sign users out)', async () => {
      const outageDb: DatabaseAccess = {
        ...fakeDb,
        verifyAccessToken: async () => {
          throw new ServiceUnavailableError();
        },
      };
      const outageApp = await buildApp({
        env,
        logger: createLogger(env),
        db: outageDb,
        rateLimit: false,
      });
      const res = await outageApp.inject({ method: 'GET', url: '/v1/me', headers: auth });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
      await outageApp.close();
    });

    it.each([
      ['GET', '/v1/business'],
      ['PATCH', '/v1/business'],
      ['GET', '/v1/branches'],
      ['POST', '/v1/branches'],
      ['GET', '/v1/employees'],
      ['GET', '/v1/invitations'],
      ['POST', '/v1/invitations'],
      ['POST', '/v1/invitations/accept'],
      ['POST', '/v1/businesses'],
      ['GET', '/v1/categories'],
      ['POST', '/v1/categories'],
      ['PATCH', '/v1/categories/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/tax-categories'],
      ['POST', '/v1/tax-categories'],
      ['POST', '/v1/tax-categories/3f2504e0-4f89-41d3-9a0c-0305e82c3301/rates'],
      ['GET', '/v1/products'],
      ['GET', '/v1/products/export'],
      ['POST', '/v1/products/import'],
      ['GET', '/v1/sales?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/sales/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/sales'],
      ['GET', '/v1/parked-sales?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/parked-sales'],
      ['POST', '/v1/sales/3f2504e0-4f89-41d3-9a0c-0305e82c3301/refunds'],
      ['GET', '/v1/refunds/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/registers?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/registers'],
      ['PATCH', '/v1/registers/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/shifts/current?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/shifts?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/shifts/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/shifts'],
      ['POST', '/v1/shifts/3f2504e0-4f89-41d3-9a0c-0305e82c3301/close'],
      ['POST', '/v1/shifts/3f2504e0-4f89-41d3-9a0c-0305e82c3301/movements'],
      ['POST', '/v1/shifts/3f2504e0-4f89-41d3-9a0c-0305e82c3301/review'],
      ['GET', '/v1/suppliers'],
      ['POST', '/v1/suppliers'],
      ['GET', '/v1/suppliers/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['PATCH', '/v1/suppliers/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/purchase-orders?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/purchase-orders'],
      ['GET', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['PUT', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/submit'],
      ['POST', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/approve'],
      ['POST', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/decline'],
      ['POST', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/cancel'],
      ['GET', '/v1/purchasing/settings'],
      ['PUT', '/v1/purchasing/settings'],
      ['POST', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/close'],
      ['GET', '/v1/receipts?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/receipts'],
      ['POST', '/v1/purchase-orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/receipts'],
      ['GET', '/v1/receipts/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['PUT', '/v1/receipts/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/receipts/3f2504e0-4f89-41d3-9a0c-0305e82c3301/confirm'],
      ['POST', '/v1/receipts/3f2504e0-4f89-41d3-9a0c-0305e82c3301/discard'],
      ['GET', '/v1/variants/3f2504e0-4f89-41d3-9a0c-0305e82c3301/cost-history'],
      ['GET', '/v1/variants/3f2504e0-4f89-41d3-9a0c-0305e82c3301/purchases'],
      ['GET', '/v1/reports/sales?from=2026-01-01&to=2026-01-31'],
      ['GET', '/v1/reports/sales/export?section=series&from=2026-01-01&to=2026-01-31'],
      ['GET', '/v1/reports/stock'],
      ['GET', '/v1/offline/settings'],
      ['PUT', '/v1/offline/settings'],
      ['GET', '/v1/offline/snapshot'],
      ['POST', '/v1/offline/sales'],
      ['GET', '/v1/offline/review'],
      ['POST', '/v1/offline/sales/3f2504e0-4f89-41d3-9a0c-0305e82c3301/review'],
      ['GET', '/v1/reports/stock/export?section=summary'],
      ['GET', '/v1/reports/vat?from=2026-01-01&to=2026-01-31'],
      ['GET', '/v1/reports/vat/export?from=2026-01-01&to=2026-01-31'],
      ['GET', '/v1/reports/registers?from=2026-01-01&to=2026-01-31'],
      ['GET', '/v1/reports/registers/export?from=2026-01-01&to=2026-01-31'],
      ['GET', '/v1/loyalty'],
      ['PUT', '/v1/loyalty/settings'],
      ['POST', '/v1/loyalty/rewards'],
      ['PATCH', '/v1/loyalty/rewards/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/loyalty/enrol'],
      ['POST', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/loyalty/leave'],
      ['POST', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/loyalty/adjust'],
      ['GET', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/loyalty'],
      ['GET', '/v1/customers'],
      ['POST', '/v1/customers'],
      ['GET', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['PUT', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/anonymise'],
      ['GET', '/v1/customers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/purchases'],
      ['POST', '/v1/parked-sales/3f2504e0-4f89-41d3-9a0c-0305e82c3301/resume'],
      ['DELETE', '/v1/parked-sales/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['PUT', '/v1/products/3f2504e0-4f89-41d3-9a0c-0305e82c3301/image'],
      ['DELETE', '/v1/products/3f2504e0-4f89-41d3-9a0c-0305e82c3301/image'],
      ['GET', '/v1/products/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/products'],
      ['PATCH', '/v1/products/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/products/3f2504e0-4f89-41d3-9a0c-0305e82c3301/variants'],
      ['GET', '/v1/variants/lookup?code=123'],
      ['PATCH', '/v1/variants/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/variants/3f2504e0-4f89-41d3-9a0c-0305e82c3301/barcodes'],
      ['DELETE', '/v1/barcodes/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/stock?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/stock/summary?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/stock/movements?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/stock/adjustments'],
      ['POST', '/v1/stock/movements/3f2504e0-4f89-41d3-9a0c-0305e82c3301/reverse'],
      ['PUT', '/v1/stock/reorder-level'],
      ['GET', '/v1/transfers?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/transfers/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['POST', '/v1/transfers'],
      ['POST', '/v1/transfers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/receive'],
      ['POST', '/v1/transfers/3f2504e0-4f89-41d3-9a0c-0305e82c3301/cancel'],
      ['GET', '/v1/stocktakes?branchId=3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/stocktakes/3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
      ['GET', '/v1/stocktakes/3f2504e0-4f89-41d3-9a0c-0305e82c3301/lines'],
      ['POST', '/v1/stocktakes'],
      ['PUT', '/v1/stocktakes/3f2504e0-4f89-41d3-9a0c-0305e82c3301/counts'],
      ['POST', '/v1/stocktakes/3f2504e0-4f89-41d3-9a0c-0305e82c3301/complete'],
      ['POST', '/v1/stocktakes/3f2504e0-4f89-41d3-9a0c-0305e82c3301/cancel'],
    ] as const)('protects %s %s', async (method, url) => {
      const res = await app.inject({ method, url, payload: method === 'GET' ? undefined : {} });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('business header', () => {
    it.each([
      ['missing', undefined],
      ['not a uuid', 'abc'],
      ['sql-looking', "1' or '1'='1"],
    ])('rejects a %s X-Business-Id with 400', async (_label, value) => {
      const headers: Record<string, string> = { ...auth };
      if (value !== undefined) headers['x-business-id'] = value;
      const res = await app.inject({ method: 'GET', url: '/v1/business', headers });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    });
  });

  describe('request bodies', () => {
    it('answers malformed JSON with 400, not 500', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/businesses',
        headers: { ...auth, 'content-type': 'application/json' },
        payload: '{"name": ',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    });

    it('validates before touching the database', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/businesses',
        headers: auth,
        payload: { name: 'A', branchName: 'Main', branchCode: '!!' },
      });
      expect(res.statusCode).toBe(400);
      const body = res.json();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details.fieldErrors).toHaveProperty('name');
      expect(body.error.details.fieldErrors).toHaveProperty('branchCode');
    });

    it('rejects an invitation token that is far too short or long', async () => {
      for (const token of ['short', 'x'.repeat(500)]) {
        const res = await app.inject({
          method: 'POST',
          url: '/v1/invitations/accept',
          headers: auth,
          payload: { token },
        });
        expect(res.statusCode).toBe(400);
      }
    });
  });

  describe('platform protections', () => {
    it('sends security headers', async () => {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
    });

    it('allows the browser to send Authorization and X-Business-Id', async () => {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/v1/business',
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization,x-business-id',
        },
      });
      expect(res.statusCode).toBeLessThan(300);
      const allowed = String(res.headers['access-control-allow-headers']).toLowerCase();
      expect(allowed).toContain('x-business-id');
      expect(allowed).toContain('authorization');
    });

    it('lets the page read the suggested file name of a download', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { origin: 'http://localhost:5173' },
      });
      expect(String(res.headers['access-control-expose-headers']).toLowerCase()).toContain(
        'content-disposition',
      );
    });

    it('allows a CSV upload from the page (text/csv is not a simple content type)', async () => {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/v1/products/import',
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type,x-business-id',
        },
      });
      expect(res.statusCode).toBeLessThan(300);
      expect(String(res.headers['access-control-allow-headers']).toLowerCase()).toContain(
        'content-type',
      );
    });

    it('does not allow other origins', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { origin: 'https://evil.example' },
      });
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
});

describe('rate limiting (no database)', () => {
  it('returns 429 with a Retry-After header once the limit is exceeded', async () => {
    const limited = await buildApp({ env, logger: createLogger(env), db: fakeDb, rateLimit: true });
    const statuses: number[] = [];
    let last;
    for (let i = 0; i < 12; i += 1) {
      last = await limited.inject({
        method: 'POST',
        url: '/v1/businesses',
        headers: auth,
        payload: {},
      });
      statuses.push(last.statusCode);
    }
    expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    expect(last?.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(last?.headers['retry-after']).toBeDefined();
    await limited.close();
  });
});
