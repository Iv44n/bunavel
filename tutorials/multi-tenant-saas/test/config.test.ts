import { describe, expect, test } from 'bun:test';
import { appConfig } from '../src/config/app.config';

// No database needed: these always run. The environment is passed in, not changed.
describe('appConfig', () => {
  test('development defaults apply outside production', () => {
    expect(appConfig({})).toMatchObject({
      databaseUrl: 'postgres://bunavel:bunavel@localhost:5432/bunavel',
      appUrl: 'http://localhost:5173',
      mailFrom: 'Acme <team@acme.dev>',
      resendApiKey: '',
    });
  });

  test('production refuses to start without its settings', () => {
    const env: Record<string, string> = { NODE_ENV: 'production' };

    expect(() => appConfig(env)).toThrow('DATABASE_URL must be set in production');

    env.DATABASE_URL = 'postgres://db/app';
    expect(() => appConfig(env)).toThrow('APP_URL must be set in production');

    env.APP_URL = 'https://app.acme.dev';
    expect(() => appConfig(env)).toThrow('RESEND_API_KEY must be set in production');

    // The empty placeholder from .env.example doesn't count as set.
    env.RESEND_API_KEY = '';
    expect(() => appConfig(env)).toThrow('RESEND_API_KEY must be set in production');

    env.RESEND_API_KEY = 're_live_key';
    expect(appConfig(env).appUrl).toBe('https://app.acme.dev');
  });
});
