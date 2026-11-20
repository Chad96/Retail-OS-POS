import { describe, expect, it, vi } from 'vitest';
import { createAuthStore, describeAuthError } from './auth-store.js';

const session = (overrides = {}) => ({
  access_token: 'token-123',
  user: {
    id: 'u1',
    email: 'ann@example.test',
    user_metadata: { full_name: 'Ann Lee' },
    ...overrides,
  },
});

function fakeClient({ stored = null } = {}) {
  /** @type {((event: string, s: unknown) => void) | undefined} */
  let listener;
  return {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: stored } })),
      onAuthStateChange: vi.fn((callback) => {
        listener = callback;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      signOut: vi.fn(async () => ({ error: null })),
    },
    emit: (event, s) => listener?.(event, s),
  };
}

describe('auth store', () => {
  it('starts loading, then reports signed-out when there is no stored session', async () => {
    const client = fakeClient();
    const store = createAuthStore(client);
    expect(store.getState().status).toBe('loading');
    await store.whenReady();
    expect(store.getState()).toEqual({ status: 'signed-out', user: null });
  });

  it('restores a stored session on start', async () => {
    const store = createAuthStore(fakeClient({ stored: session() }));
    await store.whenReady();
    expect(store.getState()).toEqual({
      status: 'signed-in',
      user: { id: 'u1', email: 'ann@example.test', fullName: 'Ann Lee' },
    });
  });

  it('falls back to signed-out if reading the session fails', async () => {
    const client = fakeClient();
    client.auth.getSession.mockRejectedValue(new Error('storage blocked'));
    const store = createAuthStore(client);
    await store.whenReady();
    expect(store.getState().status).toBe('signed-out');
  });

  it('follows auth events (sign-in elsewhere, token expiry, sign-out)', async () => {
    const client = fakeClient();
    const store = createAuthStore(client);
    await store.whenReady();
    const listener = vi.fn();
    store.subscribe(listener);

    client.emit('SIGNED_IN', session());
    expect(store.getState().status).toBe('signed-in');
    client.emit('SIGNED_OUT', null);
    expect(store.getState().status).toBe('signed-out');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('signs in and applies the session immediately (before the async event)', async () => {
    const client = fakeClient();
    client.auth.signInWithPassword.mockResolvedValue({ data: { session: session() }, error: null });
    const store = createAuthStore(client);
    await store.whenReady();

    const result = await store.signIn('ann@example.test', 'pw');
    expect(result).toEqual({ ok: true });
    expect(store.getState().status).toBe('signed-in');
  });

  it('turns credential errors into one vague, friendly message', async () => {
    const client = fakeClient();
    client.auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: { message: 'Invalid login credentials', code: 'invalid_credentials' },
    });
    const store = createAuthStore(client);
    await store.whenReady();

    const result = await store.signIn('who@example.test', 'nope');
    expect(result).toEqual({ ok: false, message: 'Incorrect email or password.' });
    expect(store.getState().status).toBe('signed-out');
  });

  it('signs up with the full name as metadata and detects email confirmation', async () => {
    const client = fakeClient();
    const store = createAuthStore(client);
    await store.whenReady();

    client.auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
    const pending = await store.signUp({
      fullName: 'Ann Lee',
      email: 'ann@example.test',
      password: 'password1',
    });
    expect(pending).toEqual({ ok: true, needsConfirmation: true });
    expect(client.auth.signUp).toHaveBeenCalledWith({
      email: 'ann@example.test',
      password: 'password1',
      options: { data: { full_name: 'Ann Lee' } },
    });
    expect(store.getState().status).toBe('signed-out');

    client.auth.signUp.mockResolvedValue({ data: { session: session() }, error: null });
    const instant = await store.signUp({
      fullName: 'Ann Lee',
      email: 'ann@example.test',
      password: 'password1',
    });
    expect(instant).toEqual({ ok: true, needsConfirmation: false });
    expect(store.getState().status).toBe('signed-in');
  });

  it('exposes the access token and signs out', async () => {
    const client = fakeClient({ stored: session() });
    const store = createAuthStore(client);
    await store.whenReady();
    expect(await store.getAccessToken()).toBe('token-123');
    await store.signOut();
    expect(client.auth.signOut).toHaveBeenCalledOnce();
  });

  it('returns no token when signed out', async () => {
    const store = createAuthStore(fakeClient());
    await store.whenReady();
    expect(await store.getAccessToken()).toBeNull();
  });
});

describe('describeAuthError()', () => {
  it.each([
    [{ message: 'Invalid login credentials' }, /Incorrect email or password/],
    [{ message: 'Email not confirmed' }, /confirm your email/],
    [{ message: 'User already registered' }, /already exists/],
    [{ message: 'Password should be at least 8 characters', code: 'weak_password' }, /too weak/],
    [{ message: 'Too many requests', status: 429 }, /Too many attempts/],
    [{ message: 'Failed to fetch' }, /Could not reach the server/],
    [{ message: 'something odd' }, /Something went wrong/],
  ])('maps %j', (error, expected) => {
    expect(describeAuthError(error)).toMatch(expected);
  });
});
