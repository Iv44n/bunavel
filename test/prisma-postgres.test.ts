import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Injectable, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, prismaCheck } from 'bunavel/health';
import {
  PrismaBunSql,
  PrismaModule,
  getConnectionManagerToken,
  getPrismaToken,
  getTransactionHostToken,
  type PrismaOptionsFactory,
} from 'bunavel/prisma';
import { Sql, SqlModule } from 'bunavel/sql';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';
import { Orders } from './fixtures/prisma/orders';

/*
 * Against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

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

describe.skipIf(!PG_URL)('PrismaModule on Postgres (TEST_PG_URL)', () => {
  beforeAll(async () => {
    const admin = new SQL(PG_URL!);

    await createPrismaTables(admin);
    await admin.close();
  });

  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();

    const admin = new SQL(PG_URL!);

    await admin`truncate prisma_orders cascade`;
    await admin.close();
  });

  afterAll(async () => {
    const admin = new SQL(PG_URL!);

    await dropPrismaTables(admin);
    await admin.close();
  });

  test('connection: the module builds the client, owns it and disconnects on close', async () => {
    const app = await boot([PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })]);
    const prisma = app.get(getPrismaToken<PrismaClient>());

    await prisma.order.create({ data: { id: 1, item: 'book' } });
    expect(app.get(getConnectionManagerToken()).owned).toBe(true);
    await app.close();
    apps.length = 0;
    // The pool PrismaBunSql opened is closed with the client; a new query reconnects.
    expect(await prisma.order.count()).toBe(1);
    await prisma.$disconnect();
  });

  test('a bad URL fails boot, naming the client', async () => {
    await expect(
      boot([
        PrismaModule.forRoot({
          name: 'broken',
          client: PrismaClient,
          connection: 'postgres://nobody@127.0.0.1:1/none',
        }),
      ]),
    ).rejects.toThrow(/could not connect the "broken" client/);
  });

  test("sql: 'default' runs on SqlModule's pool and leaves closing it to SqlModule", async () => {
    const app = await boot(
      [
        SqlModule.forRoot({ url: PG_URL!, max: 3 }),
        PrismaModule.forRoot({ client: PrismaClient, sql: 'default' }),
      ],
      [Orders],
    );
    const svc = app.get(Orders);

    await svc.place(1);
    const sql = app.get(Sql);

    expect(await sql`select item from prisma_orders`).toEqual([{ item: 'reserved 1' }]);
    // host.sql is the Bun.sql transaction under Prisma's: both write in one transaction.
    await svc.host
      .withTransaction(async () => {
        await svc.add(2);
        await svc.host.sql`insert into prisma_orders (id, item) values (3, 'raw')`;
        throw new Error('abort');
      })
      .catch(() => {});
    expect(await svc.ids()).toEqual([1]);
    expect(await svc.host.withTransaction(() => svc.host.sql`select 1 as one`)).toEqual([
      { one: 1 },
    ]);
    expect(() => svc.host.sql).toThrow(/needs a transaction/);
  });

  test('a client you built stays connected after close, unless autoDisconnect', async () => {
    const client = new PrismaClient({ adapter: new PrismaBunSql(PG_URL!) });
    const app = await boot([PrismaModule.forRoot({ client })]);

    expect(app.get(getTransactionHostToken()).client).toBe(client);
    expect(app.get(getConnectionManagerToken()).owned).toBe(false);
    await app.close();
    apps.length = 0;
    expect(await client.order.count()).toBe(0);

    let disconnected = 0;
    const tracked = new Proxy(client, {
      get: (target, key) =>
        key === '$disconnect'
          ? async () => {
              disconnected++;
              await target.$disconnect();
            }
          : Reflect.get(target, key),
    });
    const other = await boot([PrismaModule.forRoot({ client: tracked, autoDisconnect: true })]);

    await other.close();
    apps.length = 0;
    expect(disconnected).toBe(1);
  });

  test('forRootAsync: useFactory and useClass, named clients side by side', async () => {
    @Injectable()
    class AuditOptions implements PrismaOptionsFactory {
      createPrismaOptions(name?: string) {
        expect(name).toBe('audit');

        return { client: PrismaClient, connection: PG_URL! };
      }
    }
    const app = await boot([
      SqlModule.forRoot({ url: PG_URL!, max: 2 }),
      PrismaModule.forRootAsync({ sql: true, useFactory: () => ({ client: PrismaClient }) }),
      PrismaModule.forRootAsync({ name: 'audit', useClass: AuditOptions }),
    ]);
    const main = app.get(getPrismaToken<PrismaClient>());
    const audit = app.get(getPrismaToken<PrismaClient>('audit'));

    expect(main).not.toBe(audit);
    await main.order.create({ data: { id: 1, item: 'a' } });
    expect(await audit.order.count()).toBe(1);
    expect(app.get(getConnectionManagerToken('audit')).name).toBe('audit');
  });

  test('prismaCheck() is up, and down once the database is unreachable', async () => {
    const app = await boot([
      PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! }),
      PrismaModule.forRoot({
        name: 'gone',
        client: PrismaClient,
        connection: 'postgres://nobody@127.0.0.1:1/none',
        verifyConnection: false,
      }),
      HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
    ]);
    const health = app.get(HealthCheckService);

    expect((await health.check([prismaCheck()])).status).toBe('ok');
    const down = await health.check([prismaCheck({ connection: 'gone', timeout: 2000 })]);

    expect(down.status).toBe('error');
    expect(Object.keys(down.error ?? {})).toEqual(['prisma:gone']);
  });
});
