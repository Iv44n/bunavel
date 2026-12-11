/**
 * @Transactional and the call it runs in: a transaction doesn't start once the call was
 * aborted, and rolls back when the call was aborted by the time it would commit. Drizzle and
 * TypeORM on bun:sqlite here; Prisma on Postgres (TEST_PG_URL); Mongoose on a replica set
 * (TEST_MONGO_URL).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Module,
  runOutsideCall,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import * as Drizzle from 'bunavel/drizzle';
import * as Mongoose from 'bunavel/mongoose';
import * as Prisma from 'bunavel/prisma';
import * as TypeOrm from 'bunavel/typeorm';
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import mongoose, { type Model } from 'mongoose';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createPrismaTables, dropPrismaTables, PrismaClient } from './fixtures/prisma/client';
import { Post, TagSchema, User } from './fixtures/typeorm/entities';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

// Generous, so a slow first transaction under a loaded full run still fits before it.
const DEADLINE = 250;
/** Longer than DEADLINE: the abort lands in the middle. */
const PAUSE = 500;

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(DEADLINE) });
  }
}

/** What each ORM's service offers the routes: two writes with a pause between them. */
interface Writer {
  twoWrites(pause: number): Promise<void>;
  twoWritesAnyway(pause: number): Promise<void>;
  count(): Promise<number>;
}

function routesFor(writer: Class<Writer>) {
  @Controller('/w')
  @UseInterceptors(Deadline)
  class Routes {
    private readonly writer = inject(writer);
    @Get('/tx/:pause')
    async tx(ctx: Ctx<'/tx/:pause'>) {
      await this.writer.twoWrites(Number(ctx.params.pause));

      return 'ok';
    }
    @Get('/late')
    async late() {
      await Bun.sleep(PAUSE); // aborted meanwhile: the transaction never starts
      await this.writer.twoWrites(0);

      return 'ok';
    }
    @Get('/anyway')
    async anyway() {
      await this.writer.twoWritesAnyway(PAUSE);

      return 'ok';
    }
    @Get('/outside')
    async outside() {
      await runOutsideCall(() => this.writer.twoWrites(PAUSE));

      return 'ok';
    }
  }

  return Routes;
}

async function suite(imports: unknown[], writer: Class<Writer>) {
  @Module({ imports: imports as Class[], providers: [writer], controllers: [routesFor(writer)] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);
  const svc = app.get(writer);
  const settle = () => Bun.sleep(PAUSE + 200);

  expect(await svc.count()).toBe(0); // connected before the first deadline

  expect((await app.handle('/w/tx/0')).status).toBe(200);
  expect(await svc.count()).toBe(2);

  // Both writes ran (the second after the abort, with no checkpoint between them): the
  // commit is refused, so neither stays.
  expect((await app.handle(`/w/tx/${PAUSE}`)).status).toBe(503);
  await settle();
  expect(await svc.count()).toBe(2);

  expect((await app.handle('/w/late')).status).toBe(503);
  await settle();
  expect(await svc.count()).toBe(2);

  // Opted out: the work commits whatever happened to the call.
  expect((await app.handle('/w/anyway')).status).toBe(503);
  await settle();
  expect(await svc.count()).toBe(4);
  expect((await app.handle('/w/outside')).status).toBe(503);
  await settle();
  expect(await svc.count()).toBe(6);
  expect(errors).toEqual([]);
}

// ------------------------------------------------------------------ Drizzle

const rows = sqliteTable('rows', { id: integer('id').primaryKey(), name: text('name').notNull() });

type Db = BunSQLiteDatabase<{ rows: typeof rows }>;

class DrizzleWriter implements Writer {
  @Drizzle.InjectTransactionHost() readonly host!: Drizzle.DrizzleTransactionHost<Db>;
  private next = 0;
  private async two(pause: number) {
    await this.host.tx.insert(rows).values({ id: ++this.next, name: 'a' });
    await Bun.sleep(pause);
    await this.host.tx.insert(rows).values({ id: ++this.next, name: 'b' });
  }
  @Drizzle.Transactional()
  twoWrites(pause: number) {
    return this.two(pause);
  }
  @Drizzle.Transactional({ cancellable: false })
  twoWritesAnyway(pause: number) {
    return this.two(pause);
  }
  async count() {
    return (await this.host.db.select().from(rows)).length;
  }
}

// ------------------------------------------------------------------ TypeORM

class TypeOrmWriter implements Writer {
  @TypeOrm.InjectTransactionHost() readonly host!: TypeOrm.TypeOrmTransactionHost;
  private async two(pause: number) {
    await this.host.getRepository(User).save({ name: 'a' });
    await Bun.sleep(pause);
    await this.host.getRepository(User).save({ name: 'b' });
  }
  @TypeOrm.Transactional()
  twoWrites(pause: number) {
    return this.two(pause);
  }
  @TypeOrm.Transactional({ cancellable: false })
  twoWritesAnyway(pause: number) {
    return this.two(pause);
  }
  count() {
    return this.host.getRepository(User).count();
  }
}

// ------------------------------------------------------------------ Prisma

class PrismaWriter implements Writer {
  @Prisma.InjectTransactionHost() readonly host!: Prisma.PrismaTransactionHost<PrismaClient>;
  private next = 0;
  private async two(pause: number) {
    const id = ++this.next;

    await this.host.tx.order.create({ data: { id, item: `item ${id}` } });
    await Bun.sleep(pause);
    const second = ++this.next;

    await this.host.tx.order.create({ data: { id: second, item: `item ${second}` } });
  }
  @Prisma.Transactional()
  twoWrites(pause: number) {
    return this.two(pause);
  }
  @Prisma.Transactional({ cancellable: false })
  twoWritesAnyway(pause: number) {
    return this.two(pause);
  }
  count() {
    return this.host.client.order.count();
  }
}

// ------------------------------------------------------------------ Mongoose

const Row = new mongoose.Schema({ name: String });

class MongooseWriter implements Writer {
  @Mongoose.InjectModel('Row') readonly rows!: Model<{ name: string }>;
  private async two(pause: number) {
    await this.rows.create([{ name: 'a' }]);
    await Bun.sleep(pause);
    await this.rows.create([{ name: 'b' }]);
  }
  @Mongoose.Transactional()
  twoWrites(pause: number) {
    return this.two(pause);
  }
  @Mongoose.Transactional({ cancellable: false })
  twoWritesAnyway(pause: number) {
    return this.two(pause);
  }
  count() {
    return this.rows.countDocuments();
  }
}

const PG_URL = process.env.TEST_PG_URL;
const MONGO_URL = process.env.TEST_MONGO_URL;

describe('@Transactional and an aborted call', () => {
  test('Drizzle on bun:sqlite', async () => {
    const client = new Database(':memory:');

    client.run('create table rows (id integer primary key, name text not null)');
    await suite([Drizzle.DrizzleModule.forRoot({ drizzle, client })], DrizzleWriter);
  }, 15_000);

  test('TypeORM on bun:sqlite', async () => {
    const module = TypeOrm.TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [User, Post, TagSchema],
    });

    await suite([module], TypeOrmWriter);
  }, 15_000);

  test.skipIf(!PG_URL)(
    'Prisma on Postgres (TEST_PG_URL)',
    async () => {
      const admin = new SQL(PG_URL!);

      await createPrismaTables(admin);

      try {
        await suite(
          [Prisma.PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })],
          PrismaWriter,
        );
      } finally {
        await dropPrismaTables(admin);
        await admin.close();
      }
    },
    15_000,
  );

  test.skipIf(!MONGO_URL)(
    'Mongoose on a replica set (TEST_MONGO_URL)',
    async () => {
      const dbName = `bunavel_cancel_${Bun.randomUUIDv7().replaceAll('-', '').slice(-10)}`;
      const imports = [
        Mongoose.MongooseModule.forRoot(MONGO_URL!, { dbName }),
        Mongoose.MongooseModule.forFeature([{ name: 'Row', schema: Row }]),
      ];

      try {
        await suite(imports, MongooseWriter);
      } finally {
        const admin = await mongoose.createConnection(MONGO_URL!, { dbName }).asPromise();

        await admin.dropDatabase();
        await admin.close();
      }
    },
    15_000,
  );
});
