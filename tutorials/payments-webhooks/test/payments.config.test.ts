import { describe, expect, test } from 'bun:test';
import { DEV_WEBHOOK_SECRET, paymentsConfig } from '../src/payments/payments.config';

const REAL_SECRET = 'whsec_q37wKEKfhAbR6kbWJYZgA6KlkChVpn67kHtGMHWpu0o=';
const REAL = {
  PAYMENTS_WEBHOOK_SECRET: REAL_SECRET,
  PAYMENTS_API_URL: 'https://api.provider.example/payments-api/',
  PAYMENTS_API_KEY: 'sk_live_1',
};

describe('paymentsConfig', () => {
  test('the fake provider needs an opt-in', () => {
    const fake = { webhookSecret: DEV_WEBHOOK_SECRET, api: undefined };

    expect(paymentsConfig({ PAYMENTS_FAKE: '1' })).toEqual(fake);
    expect(paymentsConfig({ NODE_ENV: 'development' })).toEqual(fake);
    expect(paymentsConfig({ NODE_ENV: 'test' })).toEqual(fake);
    // No NODE_ENV and no opt-in: the real settings are required.
    expect(() => paymentsConfig({})).toThrow('PAYMENTS_FAKE=1');
  });

  test('refuses the placeholder from .env.example and empty values', () => {
    expect(() =>
      paymentsConfig({ PAYMENTS_FAKE: '1', PAYMENTS_WEBHOOK_SECRET: 'whsec_REPLACE_ME' }),
    ).toThrow('whsec_ followed by base64');
    expect(paymentsConfig({ PAYMENTS_FAKE: '1', PAYMENTS_WEBHOOK_SECRET: '' }).webhookSecret).toBe(
      DEV_WEBHOOK_SECRET,
    );
  });

  test('refuses to start in production without real settings', () => {
    const production = { NODE_ENV: 'production', ...REAL };

    expect(() => paymentsConfig({ NODE_ENV: 'production' })).toThrow('PAYMENTS_WEBHOOK_SECRET');
    expect(() => paymentsConfig({ ...production, PAYMENTS_FAKE: '1' })).toThrow('refused');
    expect(() =>
      paymentsConfig({ ...production, PAYMENTS_WEBHOOK_SECRET: DEV_WEBHOOK_SECRET }),
    ).toThrow('development secret');
    expect(() => paymentsConfig({ ...production, PAYMENTS_API_URL: '' })).toThrow(
      'PAYMENTS_API_URL',
    );
    expect(() =>
      paymentsConfig({ ...production, PAYMENTS_API_URL: 'http://api.provider.example' }),
    ).toThrow('https://');
    expect(() => paymentsConfig({ ...production, PAYMENTS_API_URL: 'not a url' })).toThrow(
      'must be a URL',
    );
  });

  test('reads the provider API settings', () => {
    expect(paymentsConfig({ NODE_ENV: 'production', ...REAL })).toEqual({
      webhookSecret: REAL_SECRET,
      api: { url: REAL.PAYMENTS_API_URL, key: 'sk_live_1' },
    });
  });
});
