import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { PrismaModule, TransactionFinishedError } from 'bunavel/prisma';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';
import { Orders } from './fixtures/prisma/orders';

/*
 * Against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

const adapters = {
  'PrismaBunSql (connection)': () =>
    PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! }),
  '@prisma/adapter-pg': () =>
    PrismaModule.forRoot({
      client: PrismaClient,
      options: { adapter: new PrismaPg({ connectionString: PG_URL! }) },
    }),
};

describe.skipIf(!PG_URL)('PrismaModule transactions on Postgres (TEST_PG_URL)', () => {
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

  for (const [label, module] of Object.entries(adapters)) {
    describe(label, () => {
      test('@Transactional propagates through calls and rolls back together', async () => {
        const app = await boot([module()], [Orders]);
        const svc = app.get(Orders);

        await svc.place(1);
        await expect(svc.place(2, true)).rejects.toThrow('payment declined');
        expect(await svc.prisma.order.findMany({ select: { id: true, item: true } })).toEqual([
          { id: 1, item: 'reserved 1' },
        ]);
      });

      test('requiresNew commits on its own; nested savepoints roll back alone', async () => {
        const app = await boot([module()], [Orders]);
        const svc = app.get(Orders);

        await expect(svc.placeWithAudit(5)).rejects.toThrow('rolled back');
        expect(await svc.ids()).toEqual([1005]);
        await svc.host.withTransaction(async () => {
          await svc.add(7);
          await svc.host
            .withTransaction({ propagation: 'nested' }, async () => {
              await svc.add(8);
              throw new Error('inner');
            })
            .catch(() => {});
          await svc.host.withTransaction({ propagation: 'nested' }, () => svc.add(9));
        });
        expect(await svc.ids()).toEqual([7, 9, 1005]);
      });

      test('concurrent transactions each see their own tx', async () => {
        const app = await boot([module()], [Orders]);
        const svc = app.get(Orders);
        const results = await Promise.allSettled([svc.place(1), svc.place(2, true), svc.place(3)]);

        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
        expect(await svc.ids()).toEqual([1, 3]);
      });

      test('transaction config reaches Postgres (isolation level)', async () => {
        const app = await boot([module()], [Orders]);
        const host = app.get(Orders).host;
        const level = await host.withTransaction(
          { config: { isolationLevel: 'Serializable' } },
          async () => {
            const rows = await host.tx.$queryRaw<{ level: string }[]>`
              select current_setting('transaction_isolation') as level`;

            return rows[0]!.level;
          },
        );

        expect(level).toBe('serializable');
      });

      test('a unique violation is P2002', async () => {
        const app = await boot([module()], [Orders]);
        const svc = app.get(Orders);

        await svc.add(1, 'same');
        await expect(Promise.resolve(svc.add(2, 'same'))).rejects.toMatchObject({ code: 'P2002' });
      });
    });
  }

  test('ended transactions: no late join, no lost afterCommit; savepoint hooks', async () => {
    const app = await boot(
      [PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })],
      [Orders],
    );
    const svc = app.get(Orders);
    const host = svc.host;
    let late!: () => Promise<unknown[]>;
    const fired: string[] = [];

    await host.withTransaction(async () => {
      await svc.add(1);
      await host
        .withTransaction({ propagation: 'nested' }, async () => {
          await host.afterCommit(() => void fired.push('rolled-back savepoint'));
          throw new Error('inner');
        })
        .catch(() => {});
      await host.afterCommit(() => void fired.push('outer'));
      expect(fired).toEqual([]);
      // The transaction's context, to run in once it has ended: a timer could fire before COMMIT does.
      const inTransaction = AsyncLocalStorage.snapshot();

      late = () =>
        inTransaction(async () => [
          host.isTransactionActive(),
          await host.afterCommit(() => {}).catch((e: unknown) => e),
        ]);
    });
    expect(fired).toEqual(['outer']);
    const [active, hook] = await late();

    expect(active).toBe(false);
    expect(hook).toBeInstanceOf(TransactionFinishedError);
    await host.withTransaction(async () => {
      expect(host.withoutTransaction(() => host.tx)).toBe(host.client);
      await expect(
        host.withTransaction({ config: { isolationLevel: 'Serializable' } }, async () => {}),
      ).rejects.toThrow(/joins the one in progress/);
    });
  });
});
