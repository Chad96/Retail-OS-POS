import { defineConfig } from 'vitest/config';

// Integration tests run against a REAL local Supabase stack (Postgres + Auth +
// PostgREST in Docker): `supabase start`, then `npm run test:integration`.
// They exercise Row Level Security, SQL functions and the HTTP API for real,
// so they are deliberately not mocked and are kept out of `npm test`.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // One database, shared fixtures: run files one after another.
    fileParallelism: false,
  },
});
