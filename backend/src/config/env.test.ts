import { beforeEach, describe, expect, it } from 'vitest';
import { _resetEnvCacheForTests, loadEnv } from './env.js';

const validEnv = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
};

describe('loadEnv', () => {
  beforeEach(() => {
    _resetEnvCacheForTests();
  });

  it('applies defaults for optional values', () => {
    const env = loadEnv(validEnv);

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('throws a readable error when required values are missing', () => {
    expect(() => loadEnv({})).toThrowError(/Invalid environment configuration/);
  });

  it('coerces PORT from a string', () => {
    const env = loadEnv({ ...validEnv, PORT: '5000' });
    expect(env.PORT).toBe(5000);
  });

  it('keeps rate limiting ON unless explicitly disabled', () => {
    expect(loadEnv(validEnv).RATE_LIMIT_ENABLED).toBe(true);
    _resetEnvCacheForTests();
    expect(loadEnv({ ...validEnv, RATE_LIMIT_ENABLED: 'true' }).RATE_LIMIT_ENABLED).toBe(true);
    _resetEnvCacheForTests();
    expect(loadEnv({ ...validEnv, RATE_LIMIT_ENABLED: 'false' }).RATE_LIMIT_ENABLED).toBe(false);
  });

  it('rejects ambiguous rate limit values rather than guessing', () => {
    expect(() => loadEnv({ ...validEnv, RATE_LIMIT_ENABLED: 'off' })).toThrowError(
      /RATE_LIMIT_ENABLED/,
    );
    _resetEnvCacheForTests();
    expect(() => loadEnv({ ...validEnv, RATE_LIMIT_ENABLED: '0' })).toThrowError(
      /RATE_LIMIT_ENABLED/,
    );
  });
});
