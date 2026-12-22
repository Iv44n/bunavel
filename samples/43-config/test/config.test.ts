import { describe, expect, test } from 'bun:test';
import { ConfigModule, ConfigValidationError, loadConfig } from 'bunavel/config';
import { Test } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { AppConfig, DbConfig, MailConfig } from '../src/config';
import { SettingsService } from '../src/settings/settings.service';
import { validEnv } from './env';

describe('config classes', () => {
  test('values are parsed into the schema types, with defaults', async () => {
    const app = await loadConfig(AppConfig, { API_KEY: 'test-key-123', PORT: '8080' });
    const db = await loadConfig(DbConfig, { DATABASE_URL: 'postgres://localhost/cats' });

    expect(app).toEqual({
      PORT: 8080,
      NODE_ENV: 'development',
      APP_NAME: 'Cats API',
      API_KEY: 'test-key-123',
      FEATURES: [],
    });
    expect(db).toEqual({ url: 'postgres://localhost/cats', poolMax: 10 });
  });

  test('the config object is deeply frozen', async () => {
    const app = await loadConfig(AppConfig, validEnv);

    expect(Object.isFrozen(app)).toBe(true);
    expect(Object.isFrozen(app.FEATURES)).toBe(true);
    expect(() => (app.FEATURES as string[]).push('billing')).toThrow(TypeError);
  });

  test('boot fails with one error listing every invalid key, namespaced', async () => {
    const env = { PORT: 'abc', API_KEY: 'short', DATABASE_URL: 'mysql://localhost/cats' };
    const error = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] })
      .compile()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigValidationError);
    const { config, issues, message } = error as ConfigValidationError;

    // Every invalid class is reported, in load order.
    expect(config).toBe('AppConfig, DbConfig, MailConfig');
    expect(issues.map((i) => i.key)).toEqual(['PORT', 'API_KEY', 'db.url', 'mail.from']);
    expect(message).not.toContain('short');

    const db = await loadConfig(DbConfig, env).catch((e: unknown) => e);
    const mail = await loadConfig(MailConfig, { MAIL_SANDBOX: 'yes' }).catch((e: unknown) => e);

    expect((db as ConfigValidationError).issues.map((i) => i.key)).toEqual(['db.url']);
    expect((mail as ConfigValidationError).issues.map((i) => i.key)).toEqual([
      'mail.from',
      'mail.sandbox',
    ]);
  });

  test('the placeholder API key from .env.example is refused in production', async () => {
    const env = { API_KEY: 'change-me-please' };

    expect((await loadConfig(AppConfig, env)).API_KEY).toBe('change-me-please');

    const error = await loadConfig(AppConfig, { ...env, NODE_ENV: 'production' }).catch(
      (e: unknown) => e,
    );

    expect((error as ConfigValidationError).issues).toEqual([
      { key: 'API_KEY', message: 'Set a real API key in production' },
    ]);
  });

  test('formatIssue writes the text after each key', async () => {
    const error = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          load: [AppConfig],
          env: { PORT: 'abc' },
          formatIssue: () => 'invalid value',
        }),
      ],
    })
      .compile()
      .catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      'Invalid configuration for AppConfig:\n  PORT: invalid value\n  API_KEY: invalid value',
    );
  });
});

describe('SettingsService (unit)', () => {
  test('an overridden config class skips its validation', async () => {
    // DbConfig and MailConfig are still validated; AppConfig is replaced, so API_KEY can be missing.
    await using app = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          load: [AppConfig, DbConfig, MailConfig],
          env: { ...validEnv, API_KEY: undefined },
        }),
      ],
      providers: [SettingsService],
    })
      .overrideProvider(AppConfig)
      .useValue({ PORT: 0, NODE_ENV: 'test', APP_NAME: 'Test', API_KEY: '', FEATURES: ['beta'] })
      .compile();
    const settings = app.get(SettingsService);

    expect(settings.isEnabled('beta')).toBe(true);
    expect(settings.isEnabled('adoption')).toBe(false);
  });
});
