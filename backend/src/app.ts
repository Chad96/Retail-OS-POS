import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Env } from './config/env.js';
import { createAuthGuards } from './core/auth/auth-guards.js';
import { createDatabaseAccess, type AppContext, type DatabaseAccess } from './core/context.js';
import { registerErrorHandler } from './core/errors/error-handler.js';
import type { Logger } from './core/logging/logger.js';
import { branchesRoutes } from './modules/branches/branches.routes.js';
import { businessesRoutes } from './modules/businesses/businesses.routes.js';
import { categoriesRoutes } from './modules/categories/categories.routes.js';
import { employeesRoutes } from './modules/employees/employees.routes.js';
import { meRoutes } from './modules/me/me.routes.js';
import { productCsvRoutes } from './modules/product-csv/product-csv.routes.js';
import { productImagesRoutes } from './modules/product-images/product-images.routes.js';
import { productsRoutes } from './modules/products/products.routes.js';
import { parkedSalesRoutes } from './modules/parked-sales/parked-sales.routes.js';
import { customersRoutes } from './modules/customers/customers.routes.js';
import { offlineRoutes } from './modules/offline/offline.routes.js';
import { reportsRoutes } from './modules/reports/reports.routes.js';
import { loyaltyRoutes } from './modules/loyalty/loyalty.routes.js';
import { goodsReceiptsRoutes } from './modules/goods-receipts/goods-receipts.routes.js';
import { purchaseOrdersRoutes } from './modules/purchase-orders/purchase-orders.routes.js';
import { refundsRoutes } from './modules/refunds/refunds.routes.js';
import { registersRoutes } from './modules/registers/registers.routes.js';
import { suppliersRoutes } from './modules/suppliers/suppliers.routes.js';
import { salesRoutes } from './modules/sales/sales.routes.js';
import { stockRoutes } from './modules/stock/stock.routes.js';
import { stocktakesRoutes } from './modules/stocktakes/stocktakes.routes.js';
import { taxCategoriesRoutes } from './modules/tax-categories/tax-categories.routes.js';
import { transfersRoutes } from './modules/transfers/transfers.routes.js';
import { healthPlugin } from './plugins/health.plugin.js';

interface BuildAppOptions {
  env: Env;
  logger: Logger;
  /** Database/auth access. Defaults to real Supabase clients built from `env`. */
  db?: DatabaseAccess;
  /** Overrides RATE_LIMIT_ENABLED; tests that would trip shared-IP limits set false. */
  rateLimit?: boolean;
}

/**
 * Builds and fully configures the Fastify instance without starting the
 * listener. Kept separate from server.ts so integration tests can build an
 * app instance via `app.inject()` without binding a real port.
 */
export async function buildApp({
  env,
  logger,
  db,
  rateLimit: rateLimitEnabled = env.RATE_LIMIT_ENABLED,
}: BuildAppOptions): Promise<FastifyInstance> {
  // Widened to the default `FastifyServerOptions` (Logger = FastifyBaseLogger)
  // via this explicit annotation, rather than letting Fastify's generic be
  // inferred from our concrete pino instance - otherwise the resulting
  // FastifyInstance type is incompatible with plain `FastifyInstance`
  // everywhere else in the codebase (registerErrorHandler, return type, etc).
  const fastifyOptions: FastifyServerOptions = { loggerInstance: logger };
  const app = Fastify(fastifyOptions);

  await app.register(helmet);
  await app.register(cors, {
    origin: env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
    // The browser must be allowed to send the active-business header.
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Business-Id'],
    // Without this the browser hides the server's suggested file name from the page.
    exposedHeaders: ['Content-Disposition'],
  });
  await app.register(sensible);

  if (rateLimitEnabled) {
    // Generous global ceiling; sensitive routes set tighter limits via
    // `config.rateLimit`. Counted per client IP (see Phase 11 note on
    // trustProxy for production behind a load balancer).
    await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });
  }

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'RetailOS POS API',
        description: 'Backend API for the RetailOS POS platform.',
        version: '0.2.0',
      },
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  registerErrorHandler(app);

  const ctx: AppContext = { env, db: db ?? createDatabaseAccess(env) };
  const guards = createAuthGuards(ctx);

  await app.register(healthPlugin);

  await app.register(
    async (v1) => {
      await v1.register(meRoutes, { ctx, guards });
      await v1.register(businessesRoutes, { ctx, guards });
      await v1.register(branchesRoutes, { ctx, guards });
      await v1.register(employeesRoutes, { ctx, guards });
      await v1.register(taxCategoriesRoutes, { ctx, guards });
      await v1.register(categoriesRoutes, { ctx, guards });
      await v1.register(productCsvRoutes, { ctx, guards });
      await v1.register(productImagesRoutes, { ctx, guards });
      await v1.register(productsRoutes, { ctx, guards });
      await v1.register(stockRoutes, { ctx, guards });
      await v1.register(salesRoutes, { ctx, guards });
      await v1.register(parkedSalesRoutes, { ctx, guards });
      await v1.register(refundsRoutes, { ctx, guards });
      await v1.register(registersRoutes, { ctx, guards });
      await v1.register(suppliersRoutes, { ctx, guards });
      await v1.register(purchaseOrdersRoutes, { ctx, guards });
      await v1.register(goodsReceiptsRoutes, { ctx, guards });
      await v1.register(customersRoutes, { ctx, guards });
      await v1.register(loyaltyRoutes, { ctx, guards });
      await v1.register(reportsRoutes, { ctx, guards });
      await v1.register(offlineRoutes, { ctx, guards });
      await v1.register(transfersRoutes, { ctx, guards });
      await v1.register(stocktakesRoutes, { ctx, guards });
    },
    { prefix: '/v1' },
  );

  return app;
}
