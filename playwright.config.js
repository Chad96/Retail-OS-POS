import { defineConfig, devices } from '@playwright/test';
import {
  BACKEND_PORT,
  BACKEND_URL,
  FRONTEND_PORT,
  FRONTEND_URL,
  localSupabase,
} from './tests/e2e/support/stack.js';

/**
 * End-to-end tests run the WHOLE system, the way a real user meets it:
 *
 *   browser -> built frontend (vite preview) -> backend API (built, node)
 *           -> LOCAL Supabase (Postgres + Auth in Docker)
 *
 * Nothing is stubbed. Start the local database first with `npm run db:start`
 * (CI does this too). The hosted Supabase project is never touched.
 */
const supabase = localSupabase();

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  // The whole stack (database, auth, API, browsers) shares one machine. With
  // many workers the local auth server's database connections time out under
  // the burst of sign-ins, which makes tests fail for reasons unrelated to the
  // app. A few workers is slower but dependable.
  workers: process.env.CI ? 2 : 3,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 1,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: FRONTEND_URL,
    trace: 'retain-on-failure',
    // The app-shell service worker is exercised manually / in Phase 9;
    // blocking it keeps each test isolated.
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: 'npm run build:backend && node backend/dist/server.js',
      url: `${BACKEND_URL}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'test',
        PORT: String(BACKEND_PORT),
        LOG_LEVEL: 'warn',
        SUPABASE_URL: supabase.url,
        SUPABASE_ANON_KEY: supabase.anonKey,
        SUPABASE_SERVICE_ROLE_KEY: supabase.serviceKey,
        CORS_ORIGIN: FRONTEND_URL,
        // Tests create many accounts from one IP; the limits have their own tests.
        RATE_LIMIT_ENABLED: 'false',
      },
    },
    {
      command: `npm run build:frontend && npm run preview --workspace=frontend -- --strictPort --port ${FRONTEND_PORT}`,
      url: FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        VITE_API_BASE_URL: BACKEND_URL,
        VITE_SUPABASE_URL: supabase.url,
        VITE_SUPABASE_ANON_KEY: supabase.anonKey,
      },
    },
  ],
});
