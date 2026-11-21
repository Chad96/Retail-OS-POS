import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../../config/env.js';

/**
 * Service-role client. Bypasses Row Level Security — use only for trusted
 * server-side operations that have already resolved tenant/permission
 * checks in application code. Never send this key or client to the browser.
 */
export function createServiceRoleClient(
  env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY'>,
): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Anonymous client used only to verify access tokens with Supabase Auth
 * (`auth.getUser(token)`). It holds no session and never queries data.
 */
export function createAuthVerifierClient(
  env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>,
): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Request-scoped client authenticated as the calling user. RLS policies
 * apply. Use this for any read/write that should be constrained by the
 * user's own database permissions rather than the service role.
 */
export function createUserScopedClient(
  env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>,
  accessToken: string,
): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}
