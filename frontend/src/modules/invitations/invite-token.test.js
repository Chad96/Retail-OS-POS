import { beforeEach, describe, expect, it } from 'vitest';
import { clearStoredToken, consumeTokenFromUrl, parseTokenFromHash } from './invite-token.js';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/accept-invite');
});

describe('parseTokenFromHash()', () => {
  it('reads the token from the URL fragment', () => {
    expect(parseTokenFromHash(`#token=${TOKEN}`)).toBe(TOKEN);
    expect(parseTokenFromHash(`token=${TOKEN}`)).toBe(TOKEN);
  });

  it.each(['', '#', '#token=', '#token=short', '#other=abc', `#token=${'x'.repeat(300)}`])(
    'rejects %j',
    (hash) => {
      expect(parseTokenFromHash(hash)).toBeNull();
    },
  );
});

describe('consumeTokenFromUrl()', () => {
  it('takes the token from the fragment, stores it and scrubs the address bar', () => {
    window.history.replaceState(null, '', `/accept-invite?x=1#token=${TOKEN}`);
    expect(consumeTokenFromUrl()).toBe(TOKEN);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname + window.location.search).toBe('/accept-invite?x=1');
    expect(window.sessionStorage.getItem('retailos:pending-invite')).toBe(TOKEN);
  });

  it('returns the stored token on a later visit in the same tab (after sign-in)', () => {
    window.history.replaceState(null, '', `/accept-invite#token=${TOKEN}`);
    consumeTokenFromUrl();
    window.history.replaceState(null, '', '/accept-invite');
    expect(consumeTokenFromUrl()).toBe(TOKEN);
  });

  it('returns null when there is no token anywhere', () => {
    expect(consumeTokenFromUrl()).toBeNull();
  });

  it('forgets the token once cleared', () => {
    window.history.replaceState(null, '', `/accept-invite#token=${TOKEN}`);
    consumeTokenFromUrl();
    clearStoredToken();
    expect(consumeTokenFromUrl()).toBeNull();
  });

  it('still works when storage is unavailable', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    window.history.replaceState(null, '', `/accept-invite#token=${TOKEN}`);
    expect(
      consumeTokenFromUrl({
        location: window.location,
        history: window.history,
        sessionStorage: /** @type {any} */ (broken),
      }),
    ).toBe(TOKEN);
    expect(() => clearStoredToken(/** @type {any} */ (broken))).not.toThrow();
  });
});
