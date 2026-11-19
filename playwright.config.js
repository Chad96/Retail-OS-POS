import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run against the *production build* of the frontend
 * (`vite preview`), so they exercise exactly what ships. The backend is not
 * started: tests stub `/health` with page.route() to stay deterministic.
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
    // The app-shell service worker is exercised manually / in Phase 9;
    // blocking it keeps route stubs authoritative and runs isolated.
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'npm run build:frontend && npm run preview --workspace=frontend -- --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
