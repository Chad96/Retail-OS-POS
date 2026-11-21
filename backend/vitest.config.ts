import { defineConfig } from 'vitest/config';

// Unit tests only: fast, no Docker or database required.
// Database/API integration tests live in tests/integration and run with
// `npm run test:integration` (see vitest.integration.config.ts).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
