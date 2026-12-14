import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, prismaCheck } from 'bunavel/health';
import {
  PrismaModule,
  Transactional,
  getConnectionManagerToken,
  getPrismaToken,
  getTransactionHostToken,
  type PrismaClientLike,
} from 'bunavel/prisma';
import { SqlModule } from 'bunavel/sql';

// A client with Prisma's shape and no database: enough for registration and lifecycle.
function fakeClient(fail = false) {
  const calls: string[] = [];
  const client = {
    calls,
    async $connect() {
      calls.push('connect');
    },
    async $disconnect() {
      calls.push('disconnect');
    },
    async $executeRawUnsafe(query: string) {
      calls.push(query);

      if (fail) throw new Error('database is down');

      return 0;
    },
    async $transaction(fn: (tx: unknown) => Promise<unknown>) {
      return fn({ tx: true });
    },
  };

  return client satisfies PrismaClientLike;
}

class FakeClass {
  static built: FakeClass[] = [];
  readonly calls: string[] = [];
  constructor(readonly options: unknown) {
    FakeClass.built.push(this);
  }
  async $connect() {
    this.calls.push('connect');
  }
  async $disconnect() {
    this.calls.push('disconnect');
  }
  async $executeRawUnsafe() {
    return 0;
  }
  async $transaction(fn: (tx: unknown) => Promise<unknown>) {
    return fn(this);
  }
}

const quiet = { debug() {}, warn() {}, error() {}, log() {} };
const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('PrismaModule', () => {
  test('forRoot refuses options that cannot work, where it is called', () => {
    const client = fakeClient();

    expect(() => PrismaModule.forRoot({ client, logs: true } as never)).toThrow(
      /unknown option logs/,
    );
    expect(() => PrismaModule.forRoot({} as never)).toThrow(/client must be/);
    expect(() => PrismaModule.forRoot({ client, sql: true })).toThrow(
      /can't be used with a client you built/,
    );
    expect(() =>
      PrismaModule.forRoot({ client: FakeClass, sql: true, connection: 'postgres://x' }),
    ).toThrow(/give one of connection, sql or options.adapter/);
    expect(() =>
      PrismaModule.forRoot({ client: FakeClass, options: { adapter: {} }, sql: true }),
    ).toThrow(/give one of/);
    expect(() => PrismaModule.forRoot({ client: FakeClass, schema: 'app' })).toThrow(
      /schema applies to connection or sql/,
    );
    expect(() => PrismaModule.forRootAsync({})).toThrow(/exactly one of useFactory/);
  });

  test('a class is built with its options, connected at boot and disconnected on close', async () => {
    FakeClass.built = [];
    const adapter = { provider: 'postgres' };
    const app = await boot([PrismaModule.forRoot({ client: FakeClass, options: { adapter } })]);
    const built = FakeClass.built[0]!;

    // Injected, it follows transactions; the host holds the client itself.
    expect(app.get(getTransactionHostToken()).client).toBe(built);
    expect(app.get(getPrismaToken())).toBeInstanceOf(FakeClass);
    expect(built.options).toEqual({ adapter });
    expect(built.calls).toEqual(['connect']);
    await app.close();
    apps.length = 0;
    expect(built.calls).toEqual(['connect', 'disconnect']);
  });

  test('a client you built is connected and verified, and left connected', async () => {
    const client = fakeClient();
    const app = await boot([PrismaModule.forRoot({ client })]);

    expect(app.get(getConnectionManagerToken()).owned).toBe(false);
    await app.close();
    apps.length = 0;
    expect(client.calls).toEqual(['connect', 'SELECT 1']);
  });

  test('verifyConnection: false skips the boot query; a failing one fails boot', async () => {
    const quietClient = fakeClient(true);

    await boot([PrismaModule.forRoot({ client: quietClient, verifyConnection: false })]);
    expect(quietClient.calls).toEqual(['connect']);
    await expect(
      boot([PrismaModule.forRoot({ name: 'x', client: fakeClient(true) })]),
    ).rejects.toThrow(/could not connect the "x" client: database is down/);
  });

  test('two clients with one name fail boot', async () => {
    await expect(
      boot([
        PrismaModule.forRoot({ client: fakeClient() }),
        PrismaModule.forRoot({ client: fakeClient() }),
      ]),
    ).rejects.toThrow(/"default" is registered twice/);
  });

  test("forRootAsync: the factory's sql must match the one given up front", async () => {
    await expect(
      boot([
        SqlModule.forRoot({ name: 'one', url: 'sqlite://:memory:' }),
        PrismaModule.forRootAsync({
          name: 'a',
          sql: 'one',
          useFactory: () => ({ client: FakeClass, sql: 'two' }),
        }),
      ]),
    ).rejects.toThrow(/give sql once/);
  });

  test('@Transactional needs a host built by DI', async () => {
    class Plain {
      @Transactional('missing')
      async work() {
        return 1;
      }
    }
    await expect(new Plain().work()).rejects.toThrow(/no PrismaTransactionHost for "missing"/);
    const app = await boot([PrismaModule.forRoot({ client: fakeClient() })], [Plain]);

    await expect(app.get(Plain).work()).rejects.toThrow(/no PrismaTransactionHost for "missing"/);
    const host = app.get(getTransactionHostToken());

    expect(await host.withTransaction(async () => host.tx)).toEqual({ tx: true });
  });

  test('prismaCheck() reports a down client and an unregistered one', async () => {
    const app = await boot([
      PrismaModule.forRoot({ client: fakeClient(true), verifyConnection: false }),
      HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
    ]);
    const health = app.get(HealthCheckService);
    const down = await health.check([prismaCheck(), prismaCheck({ connection: 'nope' })]);

    expect(down.status).toBe('error');
    expect(Object.keys(down.error ?? {}).sort()).toEqual(['prisma', 'prisma:nope']);
  });
});
