import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { buildApp } from '../../../src/app.js';
import type { Env } from '../../../src/config/env.js';
import { createLogger } from '../../../src/core/logging/logger.js';

export interface LocalSupabase {
  url: string;
  anonKey: string;
  serviceKey: string;
}

/**
 * Reads connection details of the LOCAL Supabase stack, from the
 * TEST_SUPABASE_* environment variables or `supabase status -o env`.
 *
 * Safety: refuses to run against anything that is not localhost, so these
 * tests (which create users and data) can never touch a real project.
 */
export function getLocalSupabase(): LocalSupabase {
  let url = process.env.TEST_SUPABASE_URL;
  let anonKey = process.env.TEST_SUPABASE_ANON_KEY;
  let serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anonKey || !serviceKey) {
    let output: string;
    try {
      output = execSync('supabase status -o env', {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      throw new Error(
        'Local Supabase is not running. Start it with `supabase start` (Docker required) ' +
          'or set TEST_SUPABASE_URL / TEST_SUPABASE_ANON_KEY / TEST_SUPABASE_SERVICE_ROLE_KEY.',
      );
    }
    const values = new Map<string, string>();
    for (const line of output.split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (match?.[1] && match[2] !== undefined) {
        values.set(match[1], match[2].replace(/^"|"$/g, ''));
      }
    }
    url = values.get('API_URL');
    anonKey = values.get('ANON_KEY');
    serviceKey = values.get('SERVICE_ROLE_KEY');
  }

  if (!url || !anonKey || !serviceKey) {
    throw new Error('Could not determine local Supabase URL and keys.');
  }
  const host = new URL(url).hostname;
  if (!['127.0.0.1', 'localhost', '::1', 'host.docker.internal'].includes(host)) {
    throw new Error(`Refusing to run integration tests against non-local Supabase host "${host}".`);
  }
  return { url, anonKey, serviceKey };
}

export function serviceClient(local: LocalSupabase): SupabaseClient {
  return createClient(local.url, local.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** A client acting as one signed-in user (RLS applies). */
export function clientFor(local: LocalSupabase, accessToken: string): SupabaseClient {
  return createClient(local.url, local.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/** A client with no signed-in user (just the public anon key). */
export function anonClient(local: LocalSupabase): SupabaseClient {
  return createClient(local.url, local.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export interface TestUser {
  id: string;
  email: string;
  token: string;
}

export const TEST_PASSWORD = 'Test-password-123!';

/** Creates a confirmed user and signs them in, returning a real access token. */
export async function createTestUser(local: LocalSupabase, label: string): Promise<TestUser> {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
  const service = serviceClient(local);
  const created = await service.auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `Test ${label}` },
  });
  if (created.error || !created.data.user) {
    throw new Error(`createUser failed: ${created.error?.message}`);
  }

  const signedIn = await anonClient(local).auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  });
  if (signedIn.error || !signedIn.data.session) {
    throw new Error(`signIn failed: ${signedIn.error?.message}`);
  }
  return { id: created.data.user.id, email, token: signedIn.data.session.access_token };
}

/** Builds the real Fastify app wired to the local Supabase stack. */
export async function buildTestApp(local: LocalSupabase, options: { rateLimit?: boolean } = {}) {
  const env: Env = {
    NODE_ENV: 'test',
    PORT: 4000,
    LOG_LEVEL: 'fatal',
    SUPABASE_URL: local.url,
    SUPABASE_ANON_KEY: local.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: local.serviceKey,
    CORS_ORIGIN: 'http://localhost:5173',
    RATE_LIMIT_ENABLED: true,
  };
  return buildApp({ env, logger: createLogger(env), rateLimit: options.rateLimit ?? false });
}

/** Creates a business through the same SQL function the API uses. */
export async function createBusinessFor(
  local: LocalSupabase,
  user: TestUser,
  name: string,
): Promise<string> {
  const { data, error } = await serviceClient(local).rpc('create_business', {
    p_actor: user.id,
    p_name: name,
    p_vat_number: null,
    p_branch_name: `${name} Main`,
    p_branch_code: 'MAIN',
  });
  if (error) throw new Error(`create_business failed: ${error.message}`);
  return data as string;
}
