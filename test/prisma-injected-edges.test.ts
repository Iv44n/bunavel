import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Module, type Class } from 'bunavel';
import {
  InjectPrisma,
  PrismaBunSql,
  PrismaModule,
  Transactional,
  getPrismaToken,
  getTransactionHostToken,
  transactionAware,
} from 'bunavel/prisma';
import { Test, type TestingModule } from 'bunavel/testing';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';

/*
 * The injected Prisma client's edges: batches in a transaction, test overrides, $extends().
 * Against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

/** Only the injected client: no transaction host of its own. */
class Repo {
  @InjectPrisma() readonly prisma!: PrismaClient;

  add(id: number, item = `item ${id}`) {
    return this.prisma.order.create({ data: { id, item } });
  }

  @Transactional()
  async place(id: number, fail = false) {
    await this.add(id);

    if (fail) throw new Error('declined');
  }

  async ids() {
    return (await this.prisma.order.findMany({ orderBy: { id: 'asc' } })).map((o) => o.id);
  }
}

const apps: TestingModule[] = [];
const clients: { $disconnect(): Promise<void> }[] = [];
const unreachable = 'postgres://nobody@127.0.0.1:1/none';

async function boot(imports: unknown[], override?: unknown): Promise<TestingModule> {
  @Module({ imports: imports as Class[], providers: [Repo] })
  class AppModule {}
  const builder = Test.createTestingModule(AppModule);
  const app = await (
    override === undefined
      ? builder
      : builder.overrideProvider(getPrismaToken()).useValue(override as never)
  ).compile();

  apps.push(app);
  await app.init();

  return app;
}

function client() {
  const built = new PrismaClient({ adapter: new PrismaBunSql(PG_URL!) });

  clients.push(built);

  return built;
}

describe.skipIf(!PG_URL)('@InjectPrisma() edges (TEST_PG_URL)', () => {
  beforeAll(async () => {
    const admin = new SQL(PG_URL!);

    await createPrismaTables(admin);
    await admin.close();
  });

  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();

    while (clients.length) await clients.pop()!.$disconnect();

    const admin = new SQL(PG_URL!);

    await admin`truncate prisma_orders cascade`;
    await admin.close();
  });

  afterAll(async () => {
    const admin = new SQL(PG_URL!);

    await dropPrismaTables(admin);
    await admin.close();
  });

  test('a batch in a transaction is a savepoint: all of it or none', async () => {
    const app = await boot([PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })]);
    const repo = app.get(Repo);
    const host = app.get(getTransactionHostToken<PrismaClient>());

    await host.withTransaction(async () => {
      await repo.add(1);
      const failed = await repo.prisma
        .$transaction([repo.add(2), repo.add(3, 'item 1')]) // the second breaks `item`'s unique
        .catch((e: { code?: string }) => e.code);

      expect(failed).toBe('P2002');
      expect(await repo.ids()).toEqual([1]); // 2 rolled back with the savepoint
      expect(await repo.prisma.$transaction([repo.prisma.order.count(), repo.add(4)])).toEqual([
        1,
        expect.objectContaining({ id: 4 }),
      ]);
      await expect(
        repo.prisma.$transaction([repo.prisma.order.count()], { isolationLevel: 'Serializable' }),
      ).rejects.toThrow(/is a savepoint in the one in progress/);
    });
    expect(await repo.ids()).toEqual([1, 4]); // the outer transaction still committed
  });

  test('$transaction(fn) follows when nothing injects the host', async () => {
    const app = await boot([PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })]);
    const repo = app.get(Repo);

    await repo.prisma
      .$transaction(async () => {
        await repo.add(1);
        throw new Error('rolled back');
      })
      .catch(() => {});
    await expect(repo.place(2, true)).rejects.toThrow('declined');
    expect(await repo.ids()).toEqual([]);
  });

  test('an override wrapped with transactionAware() follows; a bare one does not', async () => {
    const wrapped = await boot(
      [PrismaModule.forRoot({ client: PrismaClient, connection: unreachable })],
      transactionAware(client()),
    );

    await expect(wrapped.get(Repo).place(1, true)).rejects.toThrow('declined');
    expect(await wrapped.get(Repo).ids()).toEqual([]);
    expect(wrapped.get(getTransactionHostToken()).name).toBe('default');
    const bare = await boot(
      [PrismaModule.forRoot({ client: PrismaClient, connection: unreachable })],
      client(),
    );

    await expect(bare.get(Repo).place(2, true)).rejects.toThrow('declined');
    expect(await bare.get(Repo).ids()).toEqual([2]); // ran outside the transaction
  });

  test('$extends(): from the injected client it is the client; before forRoot it follows', async () => {
    const app = await boot([PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })]);
    const repo = app.get(Repo);
    const host = app.get(getTransactionHostToken<PrismaClient>());
    const extended = repo.prisma.$extends({});

    await host
      .withTransaction(async () => {
        await repo.add(1);
        // Its own transaction on another connection: doesn't see 1, and commits on its own.
        await extended.$transaction(async (tx) => {
          expect(await tx.order.count()).toBe(0);
          await tx.order.create({ data: { id: 2, item: 'own' } });
        });
        throw new Error('outer rolled back');
      })
      .catch(() => {});
    expect(await repo.ids()).toEqual([2]);

    // Extended before it is registered: the injected client is the extended one, and follows.
    const labelled = client().$extends({
      result: { order: { label: { needs: { item: true }, compute: (o) => `#${o.item}` } } },
    });
    const extendedRepo = (await boot([PrismaModule.forRoot({ client: labelled })])).get(Repo);
    const prisma = extendedRepo.prisma as unknown as typeof labelled;

    await expect(extendedRepo.place(3, true)).rejects.toThrow('declined');
    expect(await extendedRepo.ids()).toEqual([2]);
    expect((await prisma.order.findUnique({ where: { id: 2 } }))?.label).toBe('#own');
  });
});
