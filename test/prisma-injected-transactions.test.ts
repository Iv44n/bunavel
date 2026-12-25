import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { PrismaPg } from '@prisma/adapter-pg';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  InjectPrisma,
  InjectTransactionHost,
  PrismaModule,
  PrismaTransactionHost,
  Transactional,
} from 'bunavel/prisma';
import { unwrapSql } from 'bunavel/sql';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';

/*
 * The client @InjectPrisma() injects follows @Transactional() and the host's transactions.
 * Against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

/** A service that only uses the injected clients (the hosts are for the assertions). */
class Orders {
  @InjectPrisma() readonly prisma!: PrismaClient;
  @InjectPrisma('audit') readonly audit!: PrismaClient;
  @InjectTransactionHost() readonly host!: PrismaTransactionHost<PrismaClient>;

  add(id: number, item = `item ${id}`) {
    return this.prisma.order.create({ data: { id, item } });
  }

  @Transactional()
  async place(id: number, fail = false) {
    await this.add(id);
    await this.rename(id); // another method, no host: same transaction

    if (fail) throw new Error('payment declined');
  }

  async rename(id: number) {
    await this.prisma.order.update({ where: { id }, data: { item: `placed ${id}` } });
  }

  @Transactional({ propagation: 'nested' })
  async savepoint(id: number, fail: boolean) {
    await this.add(id);

    if (fail) throw new Error('savepoint failed');
  }

  @Transactional({ propagation: 'requiresNew' })
  async own(id: number) {
    await this.add(id);
  }

  @Transactional()
  async outer(gate?: Promise<void>, reached?: () => void) {
    await this.add(1);
    await this.savepoint(2, true).catch(() => {});
    await this.savepoint(3, false);
    await this.own(4); // commits on its own
    reached?.();
    await gate;
    throw new Error('outer rolled back');
  }

  @Transactional({ connection: 'audit' })
  async audited(id: number) {
    await this.audit.order.create({ data: { id, item: 'audit' } });
  }

  async ids(client: PrismaClient = this.prisma) {
    return (await client.order.findMany({ orderBy: { id: 'asc' } })).map((o) => o.id);
  }
}

const apps: Application[] = [];

async function boot(main: unknown): Promise<Orders> {
  @Module({
    imports: [
      main as Class,
      PrismaModule.forRoot({ name: 'audit', client: PrismaClient, connection: PG_URL! }),
    ],
    providers: [Orders],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app.get(Orders);
}

const adapters = {
  PrismaBunSql: () => PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! }),
  '@prisma/adapter-pg': () =>
    PrismaModule.forRoot({
      client: PrismaClient,
      options: { adapter: new PrismaPg({ connectionString: PG_URL! }) },
    }),
};

describe.skipIf(!PG_URL)('@InjectPrisma() client in transactions (TEST_PG_URL)', () => {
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
      test('commits and rolls back with @Transactional()', async () => {
        const svc = await boot(module());

        await svc.place(1);
        await expect(svc.place(2, true)).rejects.toThrow('payment declined');
        expect(await svc.prisma.order.findMany({ select: { id: true, item: true } })).toEqual([
          { id: 1, item: 'placed 1' },
        ]);
      });

      test('nested savepoints and requiresNew propagate', async () => {
        const svc = await boot(module());

        await expect(svc.outer()).rejects.toThrow('outer rolled back');
        expect(await svc.ids()).toEqual([4]);
      });

      test('concurrent calls each use their own transaction, or none', async () => {
        const svc = await boot(module());
        let open!: () => void;
        const gate = new Promise<void>((resolve) => (open = resolve));
        let reached!: () => void;
        // Waits for outer() to reach the gate, own(4) committed, rather than for a fixed time.
        const atGate = new Promise<void>((resolve) => (reached = resolve));
        const outer = svc.outer(gate, reached).catch((e: Error) => e.message);

        await atGate;
        // Outside any transaction: the client, which sees only what committed (4).
        expect(await svc.ids()).toEqual([4]);
        await svc.host.withTransaction(async () => {
          await svc.add(10);
          expect(await svc.ids()).toEqual([4, 10]); // not 1 or 3: those are the other one's
        });
        open();
        expect(await outer).toBe('outer rolled back');
        const results = await Promise.allSettled([svc.place(5), svc.place(6, true), svc.place(7)]);

        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
        expect(await svc.ids()).toEqual([4, 5, 7, 10]);
      });

      test('host.tx and the injected client are the same transaction', async () => {
        const svc = await boot(module());
        const txid = (client: PrismaClient) =>
          client.$queryRaw<{ id: string }[]>`select txid_current()::text as id`;

        await svc.host.withTransaction(async () => {
          await svc.host.tx.order.create({ data: { id: 1, item: 'by host' } });
          expect(await svc.ids()).toEqual([1]);
          expect(await txid(svc.prisma)).toEqual(await txid(svc.host.tx as PrismaClient));
        });
        expect(await txid(svc.prisma)).not.toEqual(await txid(svc.prisma)); // autocommit
        expect(svc.host.tx).toBe(svc.host.client);
        expect(Object.getPrototypeOf(svc.prisma)).toBe(Object.getPrototypeOf(svc.host.client));
      });
    });
  }

  test('two named clients each follow only their own transaction', async () => {
    const svc = await boot(adapters.PrismaBunSql());

    await svc.host
      .withTransaction(async () => {
        await svc.add(1);
        expect(await svc.ids(svc.audit)).toEqual([]); // audit isn't in this transaction
        await svc.audited(2); // audit's own transaction commits now
        expect(await svc.ids()).toEqual([1, 2]);
        throw new Error('main rolled back');
      })
      .catch(() => {});
    expect(await svc.ids(svc.audit)).toEqual([2]);
  });

  test('$transaction: through the host outside a transaction, a savepoint inside', async () => {
    const svc = await boot(adapters.PrismaBunSql());

    // Outside: a transaction the injected client follows in the callback.
    await svc.prisma
      .$transaction(async (tx) => {
        expect(tx).toBe(svc.host.tx as never);
        await svc.add(1);
        throw new Error('rolled back');
      })
      .catch(() => {});
    expect(await svc.ids()).toEqual([]);
    const level = await svc.prisma.$transaction(
      (tx) => tx.$queryRaw<{ l: string }[]>`select current_setting('transaction_isolation') as l`,
      { isolationLevel: 'Serializable' },
    );

    expect(level).toEqual([{ l: 'serializable' }]);
    await svc.host.withTransaction(async () => {
      await svc.add(2);
      await svc.prisma
        .$transaction(async () => {
          await svc.add(3);
          throw new Error('savepoint only');
        })
        .catch(() => {});
      await svc.prisma.$transaction(() => svc.add(4));
      // A batch runs in the open transaction, in order.
      const counts = await svc.prisma.$transaction([svc.prisma.order.count(), svc.add(5)]);

      expect(counts[0]).toBe(2);
      await expect(
        svc.prisma.$transaction(async () => {}, { isolationLevel: 'Serializable' }),
      ).rejects.toThrow(/is a savepoint in the one in progress/);
    });
    expect(await svc.ids()).toEqual([2, 4, 5]);
    expect(await svc.prisma.$transaction([svc.prisma.order.count()])).toEqual([3]);
  });

  test('client-only members resolve on the client inside a transaction', async () => {
    const svc = await boot(adapters.PrismaBunSql());
    const extended = svc.prisma.$extends({});

    await svc.host.withTransaction(async () => {
      const tx = svc.host.tx as unknown as Record<string, unknown>;

      expect(tx.$connect).toBeUndefined();
      await svc.prisma.$connect(); // the client's: already connected, a no-op
      expect(typeof svc.prisma.$on).toBe('function');
      await svc.add(1);
      // $extends() clients are the client's, outside the transaction.
      expect(await svc.prisma.$extends({}).order.count()).toBe(0);
      expect(await extended.order.count()).toBe(0);
      expect('order' in svc.prisma && '$disconnect' in svc.prisma).toBe(true);
    });
  });

  test('unwrapSql() and the outbox see the transaction under the injected client', async () => {
    const svc = await boot(adapters.PrismaBunSql());

    expect(unwrapSql(svc.prisma)).toBeUndefined();
    await svc.host.withTransaction(async () => {
      expect(unwrapSql(svc.prisma)).toBe(svc.host.sql);
    });
  });
});
