import { describe, expect, test } from 'bun:test';
import { authRateLimit } from '../src/accounts/auth-rate-limit';
import { databaseUrl } from '../src/database/database-url';

describe('settings from the environment', () => {
  test('the sign-in limit defaults to 10 a minute, without trusting proxies', () => {
    expect(authRateLimit({})).toEqual({ throttlers: [{ ttl: 60_000, limit: 10 }] });
  });

  test('AUTH_RATE_LIMIT and TRUST_PROXY are counts', () => {
    expect(authRateLimit({ AUTH_RATE_LIMIT: '5', TRUST_PROXY: '2' })).toEqual({
      throttlers: [{ ttl: 60_000, limit: 5 }],
      trustProxy: 2,
    });
    expect(() => authRateLimit({ AUTH_RATE_LIMIT: '0' })).toThrow('AUTH_RATE_LIMIT');
    expect(() => authRateLimit({ AUTH_RATE_LIMIT: 'ten' })).toThrow('AUTH_RATE_LIMIT');
    expect(() => authRateLimit({ TRUST_PROXY: 'yes' })).toThrow('TRUST_PROXY');
    expect(() => authRateLimit({ TRUST_PROXY: '-1' })).toThrow('TRUST_PROXY');
  });

  test('DATABASE_URL is required in production only', () => {
    expect(databaseUrl({ DATABASE_URL: 'postgres://db/shop' })).toBe('postgres://db/shop');
    expect(databaseUrl({})).toBe('postgres://bunavel:bunavel@localhost:5432/bunavel');
    expect(() => databaseUrl({ NODE_ENV: 'production' })).toThrow('DATABASE_URL');
  });
});
