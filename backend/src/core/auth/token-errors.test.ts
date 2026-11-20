import { describe, expect, it } from 'vitest';
import { classifyAuthError } from './token-errors.js';

describe('classifyAuthError()', () => {
  it.each([
    ['expired or malformed token (403)', { name: 'AuthApiError', status: 403, code: 'bad_jwt' }],
    ['unknown user (404)', { name: 'AuthApiError', status: 404, code: 'user_not_found' }],
    ['invalid token (401)', { name: 'AuthApiError', status: 401 }],
    ['session missing (400)', { name: 'AuthSessionMissingError', status: 400 }],
  ])('treats %s as an invalid token', (_label, error) => {
    expect(classifyAuthError(error)).toBe('invalid');
  });

  it.each([
    ['server error', { name: 'AuthApiError', status: 500 }],
    ['bad gateway', { name: 'AuthApiError', status: 502 }],
    ['rate limited', { name: 'AuthApiError', status: 429 }],
    ['unexpected failure code', { name: 'AuthApiError', status: 400, code: 'unexpected_failure' }],
    ['network failure', { name: 'AuthRetryableFetchError', status: 0 }],
    ['no status at all', { name: 'Error' }],
    ['status zero', { status: 0 }],
  ])('treats %s as the service being unavailable, never as a bad token', (_label, error) => {
    expect(classifyAuthError(error)).toBe('unavailable');
  });
});
