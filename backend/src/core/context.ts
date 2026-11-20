import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../config/env.js';
import {
  createAuthVerifierClient,
  createServiceRoleClient,
  createUserScopedClient,
} from '../integrations/supabase/client.js';
import type { AuthUser } from './auth/auth.types.js';
import { classifyAuthError } from './auth/token-errors.js';
import { ServiceUnavailableError } from './errors/app-error.js';

/**
 * Everything a module needs to talk to the database and verify callers.
 * Injected into `buildApp` so tests can supply their own implementation.
 *
 *  - `service`: service-role client. Bypasses RLS. Only use AFTER the
 *    caller's permission has been checked, and always scope by the verified
 *    business id.
 *  - `forUser`: client acting as the caller; Row Level Security applies.
 *    Preferred for reads, so the database enforces tenancy a second time.
 *  - `verifyAccessToken`: validates a Supabase access token.
 */
export interface DatabaseAccess {
  service: SupabaseClient;
  forUser(accessToken: string): SupabaseClient;
  verifyAccessToken(accessToken: string): Promise<AuthUser | null>;
}

export interface AppContext {
  env: Env;
  db: DatabaseAccess;
}

export function createDatabaseAccess(env: Env): DatabaseAccess {
  const service = createServiceRoleClient(env);
  const verifier = createAuthVerifierClient(env);

  return {
    service,
    forUser: (accessToken) => createUserScopedClient(env, accessToken),
    async verifyAccessToken(accessToken) {
      const { data, error } = await verifier.auth.getUser(accessToken);
      if (error) {
        // A bad token means "sign in again" (401); an auth outage must not.
        if (classifyAuthError(error) === 'unavailable') {
          throw new ServiceUnavailableError();
        }
        return null;
      }
      if (!data.user) {
        return null;
      }
      return { id: data.user.id, email: data.user.email ?? null };
    },
  };
}
