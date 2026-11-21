import { createClient } from '@supabase/supabase-js';

/**
 * Browser Supabase client, used ONLY for Supabase Auth (sign-up, sign-in,
 * session refresh). All business data goes through our own backend API, which
 * verifies the token and authorises every request.
 *
 * It is built with the public publishable/anon key. The service-role key must
 * never exist in frontend code or env (anything prefixed VITE_ ships to every
 * visitor).
 *
 * @param {{ VITE_SUPABASE_URL?: string, VITE_SUPABASE_ANON_KEY?: string }} [env]
 */
export function createSupabaseBrowserClient(env = import.meta.env) {
  const url = env.VITE_SUPABASE_URL;
  const anonKey = env.VITE_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Copy .env.example to frontend/.env and fill them in.',
    );
  }

  return createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      // Magic links / OAuth redirects are not used; never parse tokens from the URL.
      detectSessionInUrl: false,
      storageKey: 'retailos-auth',
    },
  });
}
