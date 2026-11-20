import { execSync } from 'node:child_process';

export const BACKEND_PORT = 4100;
export const FRONTEND_PORT = 4173;
export const BACKEND_URL = `http://localhost:${BACKEND_PORT}`;
export const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;

/**
 * Connection details of the LOCAL Supabase stack (never the hosted project).
 * Read from TEST_SUPABASE_* variables or `supabase status -o env`.
 *
 * Refuses non-local hosts: these tests create accounts and businesses.
 */
export function localSupabase() {
  let url = process.env.TEST_SUPABASE_URL;
  let anonKey = process.env.TEST_SUPABASE_ANON_KEY;
  let serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anonKey || !serviceKey) {
    let output;
    try {
      output = execSync('supabase status -o env', {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      throw new Error(
        'Local Supabase is not running. Start it with `npm run db:start` (Docker required).',
      );
    }
    const values = new Map();
    for (const line of output.split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (match) values.set(match[1], match[2].replace(/^"|"$/g, ''));
    }
    url = values.get('API_URL');
    anonKey = values.get('ANON_KEY');
    serviceKey = values.get('SERVICE_ROLE_KEY');
  }

  if (!url || !anonKey || !serviceKey) {
    throw new Error('Could not determine local Supabase URL and keys.');
  }
  const host = new URL(url).hostname;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error(`Refusing to run end-to-end tests against non-local Supabase host "${host}".`);
  }
  return { url, anonKey, serviceKey };
}
