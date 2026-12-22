import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { Bunavel, InjectionToken, LazyModuleLoader, Module, Test, inject } from 'bunavel';
import type { DynamicModule } from 'bunavel';
import {
  ConfigModule,
  ConfigValidationError,
  defineConfig,
  loadConfig,
  registerAs,
  type ConfigClass,
  type Env,
} from 'bunavel/config';

const url = z.url('must be a URL');

class DbConfig extends registerAs('db', z.object({ url }), (env) => ({ url: env.DB })) {}
class CacheConfig extends registerAs('cache', z.object({ url }), (env) => ({ url: env.CACHE })) {}
class MailConfig extends registerAs('mail', z.object({ from: z.string('is required') }), (env) => ({
  from: env.MAIL,
})) {}

const valid = { DB: 'postgres://localhost/app', CACHE: 'redis://localhost', MAIL: 'a@b.c' };

const DB_LINES = 'Invalid configuration for DbConfig:\n  db.url: must be a URL';
const CACHE_LINES = 'Invalid configuration for CacheConfig:\n  cache.url: must be a URL';
const MAIL_LINES = 'Invalid configuration for MailConfig:\n  mail.from: is required';

function throwing(error: Error): ConfigClass {
  return class Throwing extends defineConfig(
    z.object({}).refine(() => {
      throw error;
    }),
  ) {};
}

function appOf(...imports: DynamicModule[]) {
  @Module({ imports })
  class AppModule {}

  return AppModule;
}

const load = (classes: ConfigClass[], env: Env) => ConfigModule.forRoot({ load: classes, env });

async function bootError(...imports: DynamicModule[]): Promise<ConfigValidationError> {
  const error = await Bunavel.create(appOf(...imports)).then(
    () => undefined,
    (e: unknown) => e,
  );

  expect(error).toBeInstanceOf(Error);

  return error as ConfigValidationError;
}

describe('several invalid config classes', () => {
  test('one error lists every class, in load order', async () => {
    const error = await bootError(load([DbConfig, CacheConfig, MailConfig], {}));

    expect(error).toBeInstanceOf(ConfigValidationError);
    expect(error.name).toBe('ConfigValidationError');
    expect(error.message).toBe([DB_LINES, CACHE_LINES, MAIL_LINES].join('\n'));
    expect(error.config).toBe('DbConfig, CacheConfig, MailConfig');
    expect(error.issues).toEqual([
      { key: 'db.url', message: 'must be a URL' },
      { key: 'cache.url', message: 'must be a URL' },
      { key: 'mail.from', message: 'is required' },
    ]);
    expect('cause' in error).toBe(false);
  });

  test('valid classes, before, between and after, are left out', async () => {
    const between = await bootError(
      load([DbConfig, CacheConfig, MailConfig], { CACHE: 'redis://x' }),
    );
    const around = await bootError(
      load([DbConfig, CacheConfig, MailConfig], { DB: valid.DB, MAIL: valid.MAIL }),
    );

    expect(between.config).toBe('DbConfig, MailConfig');
    expect(around.config).toBe('CacheConfig');
  });

  test('a single invalid class fails with the error loadConfig() rejects with', async () => {
    const env = { ...valid, CACHE: 'nope' };
    const error = await bootError(load([DbConfig, CacheConfig, MailConfig], env));
    const alone = (await loadConfig(CacheConfig, env).catch((e: unknown) => e)) as typeof error;

    expect(error.message).toBe(CACHE_LINES);
    expect(error.message).toBe(alone.message);
    expect(error.config).toBe(alone.config);
    expect(error.issues).toEqual(alone.issues);
    expect(Object.keys(error).sort()).toEqual(Object.keys(alone).sort());
    expect('cause' in error).toBe(false);
  });

  test('schemas with async refinements are awaited', async () => {
    const slow = (name: string, ms: number) =>
      registerAs(
        name,
        z.object({
          key: z.string().refine(async () => {
            await Bun.sleep(ms);

            return false;
          }, 'was refused'),
        }),
        () => ({ key: 'k' }),
      );

    class First extends slow('first', 10) {}
    class Second extends slow('second', 1) {}
    const error = await bootError(load([First, Second], {}));

    expect(error.config).toBe('First, Second');
    expect(error.issues.map((i) => i.key)).toEqual(['first.key', 'second.key']);
  });

  test('each forRoot() formats its own issues, and no value reaches the message', async () => {
    const env = { DB: 'hunter2', CACHE: 'hunter2' };
    const error = await bootError(
      ConfigModule.forRoot({ load: [DbConfig], env, formatIssue: (key) => `redacted ${key}` }),
      load([CacheConfig], env),
    );

    expect(error.issues).toEqual([
      { key: 'db.url', message: 'redacted db.url' },
      { key: 'cache.url', message: 'must be a URL' },
    ]);
    expect(error.message).not.toContain('hunter2');
  });

  test('a provider that depends on a config class fails with the same error', async () => {
    @Module({
      imports: [load([DbConfig, CacheConfig], {})],
      providers: [
        {
          provide: new InjectionToken<string>('pool'),
          useFactory: (cache: CacheConfig) => cache.url,
          inject: [CacheConfig],
        },
      ],
    })
    class AppModule {}
    const error = await Bunavel.create(AppModule).catch((e: unknown) => e);

    expect((error as ConfigValidationError).config).toBe('DbConfig, CacheConfig');
  });
});

describe('several forRoot() calls', () => {
  test('invalid classes of every call are listed, nested and non-global modules too', async () => {
    @Module({ imports: [ConfigModule.forRoot({ load: [CacheConfig], env: {}, global: false })] })
    class CacheModule {}
    const error = await bootError(load([DbConfig], {}), { module: CacheModule });

    expect(error.message).toBe(`${DB_LINES}\n${CACHE_LINES}`);
  });

  test('a class two calls load is listed once, unless its issues differ', async () => {
    const same = await bootError(load([DbConfig], {}), load([DbConfig, CacheConfig], {}));
    const differ = await bootError(
      load([DbConfig], {}),
      ConfigModule.forRoot({ load: [DbConfig], env: {}, formatIssue: () => 'redacted' }),
    );

    expect(same.config).toBe('DbConfig, CacheConfig');
    expect(differ.issues.map((i) => i.message)).toEqual(['must be a URL', 'redacted']);
  });

  test('a class listed twice in load is reported once', async () => {
    expect((await bootError(load([DbConfig, DbConfig], {}))).message).toBe(DB_LINES);
  });

  test('valid calls each provide their own class', async () => {
    const app = await Bunavel.create(appOf(load([DbConfig], valid), load([CacheConfig], valid)));

    expect(app.get(DbConfig).url).toBe(valid.DB);
    expect(app.get(CacheConfig).url).toBe(valid.CACHE);
  });
});

describe('providers used outside their module', () => {
  test('a copied provider reports its own class', async () => {
    const { providers } = load([DbConfig], {});

    @Module({ providers: providers!.map((p) => ({ ...(p as object) }) as typeof p) })
    class AppModule {}
    const error = await Bunavel.create(AppModule).catch((e: unknown) => e);

    expect((error as Error).message).toBe(DB_LINES);
  });

  test('a factory called by hand validates its own class', async () => {
    const factoryOf = (env: Env) =>
      (load([DbConfig, CacheConfig], env).providers![0] as { useFactory: () => Promise<DbConfig> })
        .useFactory;
    const error = await factoryOf({})().catch((e: unknown) => e);

    expect((error as Error).message).toBe(DB_LINES);
    expect((await factoryOf(valid)()).url).toBe(valid.DB);
  });
});

describe('testing overrides', () => {
  const db = { url: 'postgres://test' };

  test('an overridden class is not validated, and the others all are', async () => {
    let selected = 0;

    class Counted extends registerAs('counted', z.object({ url }), () => {
      selected++;

      return {};
    }) {}
    const root = appOf(load([CacheConfig, Counted, MailConfig], {}));
    const error = await Test.createTestingModule(root)
      .overrideProvider(Counted)
      .useValue({ url: 'x' })
      .compile()
      .catch((e: unknown) => e);

    expect((error as Error).message).toBe(`${CACHE_LINES}\n${MAIL_LINES}`);
    expect(selected).toBe(0);
  });

  test('a factory or class override is not validated either', async () => {
    const root = appOf(load([CacheConfig, DbConfig], {}));
    const byFactory = await Test.createTestingModule(root)
      .overrideProvider(DbConfig)
      .useFactory(() => db)
      .compile()
      .catch((e: unknown) => e);
    const byClass = await Test.createTestingModule(root)
      .overrideProvider(DbConfig)
      .useClass(
        class {
          readonly url = db.url;
        },
      )
      .compile()
      .catch((e: unknown) => e);

    expect((byFactory as Error).message).toBe(CACHE_LINES);
    expect((byClass as Error).message).toBe(CACHE_LINES);
  });

  test('an override whose factory calls the original one still reports its class', async () => {
    const config = load([DbConfig, CacheConfig], {});
    const original = config.providers![0] as { useFactory: () => Promise<DbConfig> };
    const error = await Test.createTestingModule(appOf(config))
      .overrideProvider(DbConfig)
      .useFactory(() => original.useFactory())
      .compile()
      .catch((e: unknown) => e);

    expect((error as ConfigValidationError).issues.map((i) => i.key).sort()).toEqual([
      'cache.url',
      'db.url',
    ]);
  });

  test('compiling the same module again applies only its own overrides', async () => {
    const root = appOf(load([DbConfig, CacheConfig], { CACHE: valid.CACHE }));
    const app = await Test.createTestingModule(root)
      .overrideProvider(DbConfig)
      .useValue(db)
      .compile();
    const error = await Test.createTestingModule(root)
      .compile()
      .catch((e: unknown) => e);

    expect(app.get(CacheConfig).url).toBe(valid.CACHE);
    expect((error as Error).message).toBe(DB_LINES);
    await app.close();
  });
});

describe('a schema that throws', () => {
  test('stops boot with its own error when no class was invalid before it', async () => {
    const boom = new Error('lookup failed');

    expect(await bootError(load([throwing(boom), DbConfig], {}))).toBe(boom as never);
    expect(await bootError(load([DbConfig, throwing(boom)], valid))).toBe(boom as never);
  });

  test('is the cause when a class was already invalid; the first one, if several throw', async () => {
    const boom = new Error('lookup failed');
    const later = throwing(new Error('another'));
    const error = await bootError(load([DbConfig, throwing(boom), later, CacheConfig], {}));

    expect(error.message).toBe(`${DB_LINES}\n${CACHE_LINES}`);
    expect(error.cause).toBe(boom);
  });

  test('a select() that throws counts the same', async () => {
    const boom = new Error('no such file');

    class Selecting extends registerAs('s', z.object({}), () => {
      throw boom;
    }) {}
    const error = await bootError(load([DbConfig, Selecting], {}));

    expect(error.message).toBe(DB_LINES);
    expect(error.cause).toBe(boom);
  });
});

test('a lazily loaded module reports its own invalid classes, and can load once fixed', async () => {
  const env: Env = {};

  class Loader {
    readonly lazy = inject(LazyModuleLoader);
  }
  @Module({ imports: [load([MailConfig], valid)], providers: [Loader] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);
  const reports = appOf(load([DbConfig, CacheConfig], env));
  const { lazy } = app.get(Loader);
  const error = await lazy.load(() => reports).catch((e: unknown) => e);

  expect((error as ConfigValidationError).config).toBe('DbConfig, CacheConfig');

  Object.assign(env, valid);
  expect((await lazy.load(() => reports)).get(DbConfig).url).toBe(valid.DB);
  await app.close();
});
