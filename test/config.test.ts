import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { Bunavel, Module, Test, inject } from 'bunavel';
import { ConfigModule, ConfigValidationError, defineConfig, registerAs } from 'bunavel/config';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  API_KEY: z.string().min(10),
  FEATURES: z
    .string()
    .default('')
    .transform((s) => s.split(',').filter(Boolean)),
});

class AppConfig extends defineConfig(EnvSchema) {}

const DbConfig = registerAs(
  'db',
  z.object({ url: z.url(), poolMax: z.coerce.number().int().positive().default(10) }),
  (env) => ({ url: env.DATABASE_URL, poolMax: env.DB_POOL_MAX }),
);

class Consumer {
  readonly app = inject(AppConfig);
  readonly db = inject(DbConfig);
}

function appModule(env: Record<string, string | undefined>) {
  @Module({
    imports: [ConfigModule.forRoot({ load: [AppConfig, DbConfig], env })],
    providers: [Consumer],
  })
  class AppModule {}

  return AppModule;
}

const validEnv = {
  API_KEY: 'super-secret-key',
  PORT: '8080',
  DATABASE_URL: 'postgres://localhost/app',
};

describe('ConfigModule', () => {
  test('coerces and applies defaults; typed inject', async () => {
    const app = await Bunavel.create(appModule(validEnv));
    const { app: cfg, db } = app.get(Consumer);
    const port: number = cfg.PORT;

    expect(port).toBe(8080);
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.FEATURES).toEqual([]);
    expect(db).toEqual({ url: 'postgres://localhost/app', poolMax: 10 });
  });

  test('result is deeply frozen', async () => {
    const app = await Bunavel.create(appModule({ ...validEnv, FEATURES: 'a,b' }));
    const cfg = app.get(AppConfig);

    expect(Object.isFrozen(cfg)).toBe(true);
    expect(Object.isFrozen(cfg.FEATURES)).toBe(true);
    expect(() => {
      (cfg as { PORT: number }).PORT = 1;
    }).toThrow();
  });

  test('aggregates every invalid key into one error without leaking values', async () => {
    const secret = 'short';
    const err = await Bunavel.create(
      appModule({ API_KEY: secret, PORT: 'not-a-number', NODE_ENV: 'staging', DATABASE_URL: 'x' }),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConfigValidationError);
    const message = (err as Error).message;

    expect(message).toContain('API_KEY:');
    expect(message).toContain('PORT:');
    expect(message).toContain('NODE_ENV:');
    expect(message).not.toContain(secret);
    expect(message).not.toContain('not-a-number');
    expect(message).not.toContain('staging');
    expect((err as ConfigValidationError).issues.map((i) => i.key).sort()).toEqual([
      'API_KEY',
      'NODE_ENV',
      'PORT',
      'db.url',
    ]);
  });

  test('namespaced config errors are prefixed', async () => {
    const err = await Bunavel.create(appModule({ ...validEnv, DATABASE_URL: undefined })).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ConfigValidationError);
    expect((err as ConfigValidationError).issues.map((i) => i.key)).toEqual(['db.url']);
  });

  test('testing override replaces config and skips its validation', async () => {
    const testApp = await Test.createTestingModule(
      appModule({ DATABASE_URL: 'postgres://localhost/app' }),
    )
      .overrideProvider(AppConfig)
      .useValue({ PORT: 1, NODE_ENV: 'test', API_KEY: 'test-key-123', FEATURES: [] })
      .compile();

    expect(testApp.get(Consumer).app.NODE_ENV).toBe('test');
  });

  test('config classes cannot be constructed directly', () => {
    expect(() => new AppConfig()).toThrow(/config token/);
  });
});

// Compile-time checks: tsc fails if these stop erroring.
function typeChecks(cfg: AppConfig) {
  // @ts-expect-error — property not in the schema
  void cfg.DATABASE_URL;
  // @ts-expect-error — PORT is a number after coercion
  const port: string = cfg.PORT;

  void port;
}

void typeChecks;

describe('ConfigModule robustness', () => {
  test('typed arrays and class instances in the parsed output do not crash boot', async () => {
    class KeyConfig extends defineConfig(
      z.object({
        SIGNING_KEY: z.string().transform((s) => Uint8Array.from(Buffer.from(s, 'base64'))),
        STARTS: z.string().transform((s) => new Date(s)),
      }),
    ) {}
    class Reader {
      readonly cfg = inject(KeyConfig);
    }
    @Module({
      imports: [
        ConfigModule.forRoot({
          load: [KeyConfig],
          env: { SIGNING_KEY: Buffer.from('secret').toString('base64'), STARTS: '2026-01-01' },
        }),
      ],
      providers: [Reader],
    })
    class M {}
    const app = await Bunavel.create(M);
    const cfg = app.get(Reader).cfg;

    expect(cfg.SIGNING_KEY).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(cfg.SIGNING_KEY)).toBe('secret');
    expect(cfg.STARTS.getUTCFullYear()).toBe(2026);
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  test('formatIssue customizes each error line', async () => {
    class Strict extends defineConfig(
      z.object({ TOKEN: z.string().min(20, 'too short: got something') }),
    ) {}
    @Module({
      imports: [
        ConfigModule.forRoot({
          load: [Strict],
          env: { TOKEN: 'abc' },
          formatIssue: (key) => `invalid (${key}, value redacted)`,
        }),
      ],
    })
    class M {}
    const err = await Bunavel.create(M).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConfigValidationError);
    expect((err as Error).message).toContain('TOKEN: invalid (TOKEN, value redacted)');
    expect((err as Error).message).not.toContain('got something');
  });
});
