import { describe, expect, test } from 'bun:test';
import { ConfigValidationError, loadConfig } from 'bunavel/config';
import { AppConfig } from '../src/config/app.config';

const secret = 'a-test-secret-a-test-secret-a-test-secret';
const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';

describe('AppConfig', () => {
  test('development gets defaults; the secret is required', async () => {
    const config = await loadConfig(AppConfig, { BETTER_AUTH_SECRET: secret, GOOGLE_CLIENT_ID });

    expect(config).toMatchObject({ BETTER_AUTH_URL: 'http://localhost:3000', AUTH_RATE_LIMIT: 10 });
    await expect(loadConfig(AppConfig, {})).rejects.toThrow('BETTER_AUTH_SECRET');
    await expect(loadConfig(AppConfig, { BETTER_AUTH_SECRET: '' })).rejects.toThrow(
      'BETTER_AUTH_SECRET',
    );
  });

  test('production refuses to guess its public URL', async () => {
    const env = { NODE_ENV: 'production', BETTER_AUTH_SECRET: secret, GOOGLE_CLIENT_ID };

    await expect(loadConfig(AppConfig, env)).rejects.toBeInstanceOf(ConfigValidationError);
    await expect(loadConfig(AppConfig, env)).rejects.toThrow(
      'BETTER_AUTH_URL: Required in production',
    );

    const config = await loadConfig(AppConfig, { ...env, BETTER_AUTH_URL: 'https://api.example' });

    expect(config.BETTER_AUTH_URL).toBe('https://api.example');
  });
});
