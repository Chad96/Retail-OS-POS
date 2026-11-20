/** The fields of a Supabase Auth error that decide how we treat it. */
export interface AuthErrorLike {
  name?: string;
  status?: number;
  code?: string;
}

/**
 * Decides what a failure from Supabase Auth's `getUser(token)` means:
 *
 *   'invalid'     the token itself is bad, expired or revoked  -> HTTP 401
 *   'unavailable' we could not find out (auth service down, overloaded,
 *                 network failure, rate limited)               -> HTTP 503
 *
 * The distinction matters: a 401 makes the browser sign the user out. A brief
 * outage of the auth service must NEVER log everybody out - clients should
 * retry instead.
 */
export function classifyAuthError(error: AuthErrorLike): 'invalid' | 'unavailable' {
  if (error.name === 'AuthRetryableFetchError') return 'unavailable';

  const status = error.status;
  if (status === undefined || status === 0) return 'unavailable'; // never reached the server
  if (status === 429 || status >= 500) return 'unavailable';
  if (error.code === 'unexpected_failure') return 'unavailable';

  // 4xx from the auth server: bad / expired / revoked token, user not found...
  return 'invalid';
}
