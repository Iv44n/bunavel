import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { PrismaPg } from '@prisma/adapter-pg';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { Outbox, OutboxInbox, OutboxModule, OutboxTransactionRequiredError } from 'bunavel/outbox';
import {
  PrismaBunSql,
  PrismaModule,
  getPrismaToken,
  getTransactionHostToken,
} from 'bunavel/prisma';
import { Sql, SqlModule } from 'bunavel/sql';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';

/*
 * PrismaBunSql (Prisma 7 on Bun.sql) against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
const OUTBOX = `pr_ob_${run}`;
const INBOX = `pr_ib_${run}`;
const quiet = { debug() {}, warn() {}, error() {}, log() {} };
const apps: Application[] = [];
const clients: PrismaClient[] = [];

async function boot(imports: unknown[]): Promise<Application> {
  @Module({ imports: imports as Class[] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

function client(adapter: PrismaBunSql | PrismaPg) {
  const c = new PrismaClient({ adapter });

  clients.push(c);

  return c;
}

// Sessions in a time zone other than UTC, where a bare timestamp parameter would shift.
const TZ = 'Asia/Tokyo';
const bunSql = () => new PrismaBunSql({ url: PG_URL!, connection: { TimeZone: TZ } });
const pgAdapter = () => new PrismaPg({ connectionString: PG_URL!, options: `-c TimeZone=${TZ}` });

// Every column type of the fixture schema.
const full = {
  id: 1,
  item: 'book',
  qty: 9007199254740993n,
  price: '12.34',
  meta: { a: 1, nested: [1, 'two', null], text: 'quote " and \\' },
  tags: ['x', 'y'],
  day: new Date('2026-01-02T00:00:00Z'),
  at: new Date('2026-03-04T05:06:07.890Z'),
  local: new Date('2026-01-02T03:04:05.678Z'),
  ratio: 1.5,
  ok: true,
  raw: new Uint8Array([0, 1, 255]),
  status: 'PAID' as const,
  ref: '0195b5c4-1111-7000-8000-000000000000',
  ints: [1, -2147483648, 2147483647],
  real: 0.1,
  reals: [1.5, 0.1, 3.4028235e38],
  jsons: [{ a: 1 }, 'str', 5, [1, 2], { n: null }, '{"x":1}', true],
};

describe.skipIf(!PG_URL)('PrismaBunSql on Postgres (TEST_PG_URL)', () => {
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

    for (const t of [OUTBOX, INBOX, `${OUTBOX}_migrations`])
      await admin.unsafe(`drop table if exists "${t}"`);

    await admin.close();
  });

  afterAll(async () => {
    const admin = new SQL(PG_URL!);

    await dropPrismaTables(admin);
    await admin.close();
  });

  test('every column type round-trips as it does on @prisma/adapter-pg', async () => {
    const bun = client(bunSql());
    const pg = client(pgAdapter());

    await bun.order.create({ data: { ...full, lines: { create: [{ sku: 'a' }, { sku: 'b' }] } } });
    const include = { lines: { select: { sku: true }, orderBy: { sku: 'asc' as const } } };
    const viaBun = await bun.order.findUniqueOrThrow({ where: { id: 1 }, include });
    const viaPg = await pg.order.findUniqueOrThrow({ where: { id: 1 }, include });

    // adapter-pg reads timestamptz in the session's zone and labels it UTC, so outside a UTC
    // session it is off by the zone's offset; PrismaBunSql keeps the instant.
    expect({ ...viaBun, at: null }).toEqual({ ...viaPg, at: null });
    expect(viaPg.at.getTime() - viaBun.at.getTime()).toBe(9 * 3600_000);
    expect({ ...viaBun, price: viaBun.price.toString() }).toEqual({
      ...full,
      lines: [{ sku: 'a' }, { sku: 'b' }],
    });
    // Filters, aggregates and raw queries decode the same.
    expect(
      await bun.order.count({ where: { tags: { has: 'y' }, qty: { gt: 5n }, status: 'PAID' } }),
    ).toBe(1);
    expect(await bun.order.aggregate({ _sum: { qty: true } })).toEqual(
      await pg.order.aggregate({ _sum: { qty: true } }),
    );
    expect(await bun.$queryRaw`select id, price, meta, day from prisma_orders`).toEqual(
      await pg.$queryRaw`select id, price, meta, day from prisma_orders`,
    );
  });

  test('timestamptz keeps the instant whatever the session time zone', async () => {
    const bun = client(bunSql());

    await bun.order.create({ data: { id: 1, item: 'tz', at: full.at } });
    const admin = new SQL(PG_URL!);
    const [row] =
      await admin`select extract(epoch from at)::float8 * 1000 as ms from prisma_orders`;

    await admin.close();
    expect(row.ms).toBe(full.at.getTime());
  });

  test('raw queries: JSON text with a cast is parsed as pg parses it', async () => {
    const bun = client(bunSql());
    const pg = client(pgAdapter());
    const text = JSON.stringify({ a: 1, list: [1, 'two'] });
    const objectParam = { a: 1 } as unknown as string; // Prisma sends it as its JSON text

    for (const [id, c] of [
      [1, bun],
      [2, pg],
    ] as const) {
      await c.$executeRaw`insert into prisma_orders (id, item, meta, jsons)
        values (${id}, ${`raw ${id}`}, ${text}::jsonb, ${[text, '"s"']}::jsonb[])`;
      await c.$executeRaw`update prisma_orders set meta = meta || ${objectParam}::jsonb where id = ${id}`;
    }

    const admin = new SQL(PG_URL!);
    const rows =
      await admin`select id, meta::text as meta, jsons::text as jsons from prisma_orders order by id`;

    await admin.close();
    expect(rows[0]).toEqual({ ...rows[1], id: 1 });
    expect(rows[0].meta).toBe('{"a": 1, "list": [1, "two"]}');
    expect(await bun.$queryRaw`select ${text}::jsonb as j, ${[text]}::json[] as js`).toEqual([
      { j: { a: 1, list: [1, 'two'] }, js: [{ a: 1, list: [1, 'two'] }] },
    ]);
  });

  test('int[], real and real[] read the same over both protocols', async () => {
    const bun = client(bunSql());

    await bun.order.create({ data: { id: 1, item: 'n', ints: [1, 2], real: 0.1, reals: [0.1] } });
    // With a parameter Bun.sql uses the binary protocol (typed arrays); without, text.
    const withParam =
      await bun.$queryRaw`select ints, real, reals from prisma_orders where id = ${1}`;
    const without = await bun.$queryRawUnsafe('select ints, real, reals from prisma_orders');

    expect(withParam).toEqual([{ ints: [1, 2], real: 0.1, reals: [0.1] }]);
    expect(without).toEqual(withParam);
  });

  test('JSON null, JSON strings and SQL NULL are kept apart', async () => {
    const { Prisma } = await import('./fixtures/prisma/client');
    const bun = client(bunSql());

    await bun.order.create({ data: { id: 1, item: 'a', meta: Prisma.JsonNull } });
    await bun.order.create({ data: { id: 2, item: 'b', meta: 'just text' } });
    await bun.order.create({ data: { id: 3, item: 'c' } });
    const admin = new SQL(PG_URL!);
    const rows = await admin`select id, jsonb_typeof(meta) as t from prisma_orders order by id`;

    await admin.close();
    expect(rows).toEqual([
      { id: 1, t: 'null' },
      { id: 2, t: 'string' },
      { id: 3, t: null },
    ]);
  });

  test('a Bun.SQL you pass is left open; the one it opens is closed on disconnect', async () => {
    const sql = new SQL(PG_URL!);
    const borrowed = client(new PrismaBunSql(sql));

    expect(await borrowed.order.count()).toBe(0);
    await borrowed.$disconnect();
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
    await sql.close();
    await expect(new PrismaBunSql('mysql://root@127.0.0.1:1/x').connect()).rejects.toThrow(
      /Postgres only/,
    );
  });

  test('outbox messages and inbox records commit and roll back with the Prisma transaction', async () => {
    const app = await boot([
      SqlModule.forRoot({ url: PG_URL!, max: 3 }),
      PrismaModule.forRoot({ client: PrismaClient, sql: 'default' }),
      OutboxModule.forRoot({
        table: OUTBOX,
        inboxTable: INBOX,
        logger: quiet,
        relay: { enabled: false },
      }),
    ]);
    const prisma = app.get(getPrismaToken<PrismaClient>());
    const host = app.get(getTransactionHostToken<PrismaClient>());
    const outbox = app.get(Outbox);
    const inbox = app.get(OutboxInbox);

    await host.withTransaction(async () => {
      await host.tx.order.create({ data: { id: 1, item: 'committed' } });
      await outbox.add(host.tx, { topic: 'order.placed', key: 'a', payload: { id: 1 } });
      await outbox.add(host.sql, { topic: 'order.placed', key: 'b', payload: { id: 1 } });
    });
    await host
      .withTransaction(async () => {
        await host.tx.order.create({ data: { id: 2, item: 'rolled back' } });
        await outbox.add(host.tx, { topic: 'order.placed', key: 'c', payload: { id: 2 } });
        throw new Error('abort');
      })
      .catch(() => {});
    // A savepoint (nested $transaction) rolls back its message alone.
    await host.withTransaction(async () => {
      await outbox.add(host.tx, { topic: 'order.placed', key: 'd', payload: {} });
      await host
        .withTransaction({ propagation: 'nested' }, async () => {
          await outbox.add(host.tx, { topic: 'order.placed', key: 'e', payload: {} });
          throw new Error('inner');
        })
        .catch(() => {});
    });
    const result = await host.withTransaction(() =>
      inbox.processInTransaction(host.tx, 'billing', 'm1', async (tx) => {
        expect(tx).toBe(host.tx);
        await tx.order.create({ data: { id: 3, item: 'billed' } });

        return 'done';
      }),
    );

    expect(result).toEqual({ duplicate: false, result: 'done' });
    await host
      .withTransaction(() =>
        inbox.processInTransaction(host.tx, 'billing', 'm2', async () => {
          throw new Error('abort');
        }),
      )
      .catch(() => {});

    const sql = app.get(Sql);
    const keys = await sql`select message_key as key from ${sql(OUTBOX)} order by message_key`;

    expect(keys.map((r: { key: string }) => r.key)).toEqual(['a', 'b', 'd']);
    expect((await prisma.order.findMany({ orderBy: { id: 'asc' } })).map((o) => o.id)).toEqual([
      1, 3,
    ]);
    expect(await inbox.has('billing', 'm2')).toBe(false);
    // The client itself, and host.tx outside a transaction, are refused.
    await expect(outbox.add(prisma, { topic: 't', payload: 1 })).rejects.toBeInstanceOf(
      OutboxTransactionRequiredError,
    );
    await expect(outbox.add(host.tx, { topic: 't', payload: 1 })).rejects.toThrow(
      /PrismaTransactionHost/,
    );
  });

  test('host.sql is refused on another adapter', async () => {
    const app = await boot([
      PrismaModule.forRoot({
        client: PrismaClient,
        options: { adapter: new PrismaPg({ connectionString: PG_URL! }) },
      }),
    ]);
    const host = app.get(getTransactionHostToken<PrismaClient>());

    await expect(host.withTransaction(async () => host.sql)).rejects.toThrow(/PrismaBunSql/);
  });
});
