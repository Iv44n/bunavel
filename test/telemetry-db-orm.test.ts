// Spans for the ORM modules' queries: Drizzle and TypeORM on SQLite always; Drizzle, Prisma
// and TypeORM on Postgres with TEST_PG_URL; Mongoose with TEST_MONGO_URL.
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { DrizzleModule, getDrizzleToken } from 'bunavel/drizzle';
import { getConnectionToken, MongooseModule } from 'bunavel/mongoose';
import { getPrismaToken, PrismaModule } from 'bunavel/prisma';
import { SqlModule } from 'bunavel/sql';
import { SpanStatusCode, trace } from 'bunavel/telemetry';
import { getDataSourceToken, TypeOrmModule } from 'bunavel/typeorm';
import { eq } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { Schema, type Connection } from 'mongoose';
import { DataSource } from 'typeorm';
import { Instrumentation } from '../packages/core/src/internal';
import { STALE_QUERY_MS, traceQueries } from '../packages/typeorm/src/utils/query-spans';
import { closeApps, spanApp } from './fixtures/db-spans';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';
import { Post, User } from './fixtures/typeorm/entities';

const PG_URL = process.env.TEST_PG_URL;
const MONGO_URL = process.env.TEST_MONGO_URL;

if (process.env.TEST_REQUIRE_SERVICES && !(PG_URL && MONGO_URL))
  throw new Error('TEST_PG_URL and TEST_MONGO_URL are required when TEST_REQUIRE_SERVICES is set');

afterEach(closeApps);

const notes = sqliteTable('notes', { id: integer('id').primaryKey(), body: text('body') });

describe('DrizzleModule spans', () => {
  test('a database it opens on Bun.sql (SQLite): queries and transactions', async () => {
    const { app, clientSpans } = await spanApp([DrizzleModule.forRoot({ connection: ':memory:' })]);
    const db = app.get(getDrizzleToken()) as never as {
      run(q: string): Promise<unknown>;
      insert: (t: typeof notes) => { values(v: object): Promise<unknown> };
      select: () => { from(t: typeof notes): { where(w: unknown): Promise<unknown[]> } };
      transaction<R>(fn: (tx: unknown) => Promise<R>): Promise<R>;
    };

    await db.run('create table notes (id integer primary key, body text)');
    await trace.startActiveSpan('outer', async () => {
      await db.insert(notes).values({ id: 1, body: 'private note' });
      await db.select().from(notes).where(eq(notes.id, 1));
      await db.transaction(async (tx) => {
        await (tx as typeof db).insert(notes).values({ id: 2, body: 'another' });
      });
    });
    const spans = await clientSpans();
    const names = spans.map((s) => s.name);

    expect(names).toContain('INSERT notes');
    expect(names).toContain('SELECT notes');
    expect(names.filter((n) => n === 'INSERT notes')).toHaveLength(2);
    expect(spans.every((s) => s.attributes['db.system.name'] === 'sqlite')).toBe(true);
    expect(JSON.stringify(spans)).not.toContain('private note');
  });

  test.skipIf(!PG_URL)('a database on SqlModule’s Postgres pool (TEST_PG_URL)', async () => {
    const { app, clientSpans } = await spanApp([
      SqlModule.forRoot(PG_URL!),
      DrizzleModule.forRoot({ sql: true }),
    ]);
    const db = app.get(getDrizzleToken()) as never as { execute(q: string): Promise<unknown> };

    await trace.startActiveSpan('outer', () => db.execute('select 1 as one'));
    const [s] = await clientSpans();

    expect(s!.name).toBe('SELECT');
    expect(s!.attributes['db.system.name']).toBe('postgresql');
    expect(s!.attributes['server.address']).toBe(new URL(PG_URL!).hostname);
  });
});

describe('TypeOrmModule spans', () => {
  test('a query that runs past STALE_QUERY_MS still ends its span', async () => {
    const { clientSpans } = await spanApp([]);
    const instrumentation = Instrumentation.latest;
    const options = { type: 'postgres', host: 'db', database: 'app' } as never;
    const Spans = traceQueries(options, () => instrumentation);
    const subscriber = new Spans() as {
      beforeQuery(e: object): void;
      afterQuery(e: object): void;
    };
    const runner = {};
    const event = { dataSource: { options }, queryRunner: runner, query: 'select pg_sleep(700)' };
    let now = 1_000;
    const clock = spyOn(performance, 'now').mockImplementation(() => now);

    try {
      await trace.startActiveSpan('outer', () => {
        subscriber.beforeQuery(event);
        now += STALE_QUERY_MS + 60_000;
        subscriber.afterQuery({ ...event, success: true });
      });
    } finally {
      clock.mockRestore();
    }

    expect((await clientSpans()).map((s) => s.attributes['db.query.text'])).toEqual([
      'select pg_sleep(?)',
    ]);
  });

  const dir = mkdtempSync(join(tmpdir(), 'bunavel-dbspans-'));

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('every query of a data source, from its query events (bun:sqlite)', async () => {
    const { app, clientSpans } = await spanApp([
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: join(dir, 'spans.sqlite'),
        entities: [User, Post],
        synchronize: true,
      }),
    ]);
    const ds = app.get(getDataSourceToken()) as DataSource;

    await trace.startActiveSpan('outer', async () => {
      await ds.getRepository(User).save({ name: 'Ada Secret' });
      await ds.getRepository(User).findOneBy({ name: 'Ada Secret' });
      await expect(ds.query('select * from no_such_table')).rejects.toThrow();
    });
    const spans = await clientSpans();
    const names = spans.map((s) => s.name);

    expect(names).toContain('INSERT to_users');
    expect(names).toContain('SELECT to_users');
    const failed = spans.find((s) => s.name === 'SELECT no_such_table')!;

    expect(failed.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans.every((s) => s.attributes['db.system.name'] === 'sqlite')).toBe(true);
    expect(JSON.stringify(spans)).not.toContain('Ada Secret');
  });

  test.skipIf(!PG_URL)('on Postgres: server and database (TEST_PG_URL)', async () => {
    const url = new URL(PG_URL!);
    const { app, clientSpans } = await spanApp([
      TypeOrmModule.forRoot({ type: 'postgres', url: PG_URL!, entities: [] }),
    ]);
    const ds = app.get(getDataSourceToken()) as DataSource;

    await trace.startActiveSpan('outer', async () => {
      await ds.query('select $1::int as n', [7]);
      await expect(ds.query('select * from no_such_table_dbspans')).rejects.toThrow();
    });
    const [ok, failed] = await clientSpans();

    expect(ok!.attributes['db.system.name']).toBe('postgresql');
    expect(ok!.attributes['server.address']).toBe(url.hostname);
    expect(ok!.attributes['db.namespace']).toBe(url.pathname.slice(1));
    expect(ok!.attributes['db.query.text']).toBe('select $1::int as n');
    expect(failed!.attributes['db.response.status_code']).toBe('42P01');
  });
});

describe.skipIf(!PG_URL)('PrismaModule spans (TEST_PG_URL)', () => {
  test('a client on its own PrismaBunSql pool and on SqlModule’s', async () => {
    const admin = new SQL(PG_URL!);

    await createPrismaTables(admin);

    try {
      for (const source of [{ connection: PG_URL! }, { sql: true as const }]) {
        const { app, clientSpans } = await spanApp([
          SqlModule.forRoot(PG_URL!),
          PrismaModule.forRoot({ client: PrismaClient, ...source }),
        ]);
        const prisma = app.get(getPrismaToken()) as PrismaClient;

        await trace.startActiveSpan('outer', async () => {
          await prisma.order.create({ data: { id: 1, item: 'secret item' } });
          await prisma.order.findMany({ where: { item: 'secret item' } });
          await prisma.$transaction(async (tx) => {
            await tx.order.deleteMany({ where: { id: 1 } });
          });
        });
        const spans = await clientSpans();
        const names = spans.map((s) => s.name);

        expect(names).toContain('INSERT public.prisma_orders');
        expect(names).toContain('SELECT public.prisma_orders');
        expect(names).toContain('DELETE public.prisma_orders');
        expect(JSON.stringify(spans)).not.toContain('secret item');
      }
    } finally {
      await dropPrismaTables(admin);
      await admin.close();
    }
  });
});

describe.skipIf(!MONGO_URL)('MongooseModule spans (TEST_MONGO_URL)', () => {
  test('a write error keeps its code with queryText: raw too (it has no message)', async () => {
    const dbName = `dbspans_${crypto.randomUUID().slice(0, 8)}`;
    const { app, clientSpans } = await spanApp(
      [MongooseModule.forRoot(MONGO_URL!, { dbName, monitorCommands: true })],
      { instrument: { db: { queryText: 'raw' } } },
    );
    const connection = app.get(getConnectionToken()) as Connection;
    const Tag = connection.model('Tag', new Schema({ slug: { type: String, unique: true } }));

    try {
      await Tag.init();
      await Tag.create({ slug: 's' });
      await trace.startActiveSpan('outer', async () => {
        await expect(Tag.create({ slug: 's' })).rejects.toThrow(/E11000/);
      });
      const duplicate = (await clientSpans()).find((s) => s.name === 'insert tags')!;

      expect(duplicate.attributes['error.type']).toBe('11000');
      expect(duplicate.status.message).toBe('11000');
    } finally {
      await connection.db!.dropDatabase();
    }
  });

  test('opt-in: without monitorCommands the driver sends no command events, so no spans', async () => {
    const dbName = `dbspans_${crypto.randomUUID().slice(0, 8)}`;
    const { app, clientSpans } = await spanApp([MongooseModule.forRoot(MONGO_URL!, { dbName })]);
    const connection = app.get(getConnectionToken()) as Connection;

    try {
      await trace.startActiveSpan('outer', () => connection.db!.collection('x').findOne({}));
      expect(await clientSpans()).toHaveLength(0);
    } finally {
      await connection.db!.dropDatabase();
    }
  });

  test('each command: operation, collection, database and server; never documents', async () => {
    const dbName = `dbspans_${crypto.randomUUID().slice(0, 8)}`;
    const { app, clientSpans } = await spanApp([
      MongooseModule.forRoot(MONGO_URL!, { dbName, monitorCommands: true }),
    ]);
    const connection = app.get(getConnectionToken()) as Connection;
    const Cat = connection.model('Cat', new Schema({ name: String }));

    try {
      await trace.startActiveSpan('outer', async () => {
        await Cat.create({ name: 'Secret Whiskers' });
        await Cat.find({ name: 'Secret Whiskers' });
        await expect(connection.db!.command({ notARealCommand: 1 } as never)).rejects.toThrow();
        // An admin command names no collection in its first field.
        await connection.db!.command({ usersInfo: 'jane' });
      });
      const spans = await clientSpans();
      const insert = spans.find((s) => s.name === 'insert cats')!;
      const find = spans.find((s) => s.name === 'find cats')!;
      const failed = spans.find((s) => s.name === 'notARealCommand')!;

      expect(insert.attributes).toMatchObject({
        'db.system.name': 'mongodb',
        'db.operation.name': 'insert',
        'db.collection.name': 'cats',
        'db.namespace': dbName,
      });
      expect(find.attributes['server.port']).toBeNumber();
      const users = spans.find((s) => s.name === 'usersInfo')!;

      expect(users.attributes['db.collection.name']).toBeUndefined();
      expect(failed.status.code).toBe(SpanStatusCode.ERROR);
      expect(failed.attributes['db.response.status_code']).toBe('59');
      expect(JSON.stringify(spans)).not.toContain('Whiskers');

      // A duplicate key comes back in an ok reply's writeErrors: the insert still failed.
      const Tag = connection.model('Tag', new Schema({ slug: { type: String, unique: true } }));

      await Tag.init();
      await Tag.create({ slug: 'secret-slug' });
      await trace.startActiveSpan('outer', async () => {
        await expect(Tag.create({ slug: 'secret-slug' })).rejects.toThrow(/E11000/);
      });
      const duplicate = (await clientSpans()).find((s) => s.name === 'insert tags')!;

      expect(duplicate.status.code).toBe(SpanStatusCode.ERROR);
      expect(duplicate.attributes['db.response.status_code']).toBe('11000');
      expect(duplicate.attributes['error.type']).toBe('11000');
      expect(JSON.stringify(duplicate)).not.toContain('secret-slug');
    } finally {
      await connection.db!.dropDatabase();
    }
  });
});
