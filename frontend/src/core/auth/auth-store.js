/**
 * Authentication state, backed by Supabase Auth.
 *
 * Holds who is signed in and nothing else; what that person may DO in a
 * business comes from the server (see workspace-store.js). Never trust
 * anything stored here for authorisation - the backend re-verifies the
 * access token on every request.
 *
 * @typedef {{ id: string, email: string | null, fullName: string }} AuthUser
 * @typedef {{ status: 'loading' | 'signed-out' | 'signed-in', user: AuthUser | null }} AuthState
 * @typedef {{ ok: true, needsConfirmation?: boolean } | { ok: false, message: string }} AuthResult
 */

/** @param {import('@supabase/supabase-js').SupabaseClient} client */
export function createAuthStore(client) {
  /** @type {AuthState} */
  let state = { status: 'loading', user: null };
  /** @type {Set<(state: AuthState) => void>} */
  const listeners = new Set();
  /** @type {() => void} */
  let markReady = () => {};
  const ready = new Promise((resolve) => {
    markReady = resolve;
  });

  /** @param {Partial<AuthState>} patch */
  const setState = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener(state));
  };

  /** @param {import('@supabase/supabase-js').Session | null} session */
  const applySession = (session) => {
    if (!session) {
      setState({ status: 'signed-out', user: null });
      return;
    }
    setState({
      status: 'signed-in',
      user: {
        id: session.user.id,
        email: session.user.email ?? null,
        fullName: String(session.user.user_metadata?.full_name ?? ''),
      },
    });
  };

  client.auth
    .getSession()
    .then(({ data }) => applySession(data.session))
    .catch(() => applySession(null))
    .finally(markReady);

  // Only update state in this callback; calling other auth methods from inside
  // it can deadlock supabase-js.
  client.auth.onAuthStateChange((_event, session) => applySession(session));

  return {
    getState: () => state,
    /** Resolves once the stored session has been read (first load). */
    whenReady: () => ready,

    /**
     * @param {(state: AuthState) => void} listener
     * @returns {() => void}
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /**
     * @param {string} email
     * @param {string} password
     * @returns {Promise<AuthResult>}
     */
    async signIn(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        return { ok: false, message: describeAuthError(error) };
      }
      // Apply immediately instead of waiting for the async auth event, so the
      // route guard sees the signed-in state on the very next navigation.
      applySession(data.session);
      return { ok: true };
    },

    /**
     * @param {{ fullName: string, email: string, password: string }} details
     * @returns {Promise<AuthResult>}
     */
    async signUp({ fullName, email, password }) {
      const { data, error } = await client.auth.signUp({
        email,
        password,
        options: { data: { full_name: fullName } },
      });
      if (error) {
        return { ok: false, message: describeAuthError(error) };
      }
      // No session means the project requires email confirmation first.
      if (data.session) applySession(data.session);
      return { ok: true, needsConfirmation: !data.session };
    },

    async signOut() {
      await client.auth.signOut();
    },

    /** @returns {Promise<string | null>} */
    async getAccessToken() {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    },
  };
}

/** @typedef {ReturnType<typeof createAuthStore>} AuthStore */

/**
 * Plain-language messages. Credentials errors are deliberately vague so the
 * form never reveals whether an email address has an account.
 *
 * @param {{ message?: string, code?: string, status?: number }} error
 */
export function describeAuthError(error) {
  const text = `${error.code ?? ''} ${error.message ?? ''}`.toLowerCase();
  if (text.includes('invalid login') || text.includes('invalid_credentials')) {
    return 'Incorrect email or password.';
  }
  if (text.includes('email not confirmed') || text.includes('email_not_confirmed')) {
    return 'Please confirm your email address first, using the link we sent you.';
  }
  if (text.includes('already registered') || text.includes('user_already_exists')) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (text.includes('password') && (text.includes('weak') || text.includes('at least'))) {
    return 'That password is too weak. Use at least 8 characters.';
  }
  if (error.status === 429 || text.includes('rate limit') || text.includes('over_')) {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (text.includes('fetch') || text.includes('network')) {
    return 'Could not reach the server. Check your internet connection and try again.';
  }
  return 'Something went wrong. Please try again.';
}
