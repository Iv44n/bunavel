/**
 * @Transactional({ cancellable: false }) and the transactions it reaches: a joined or nested
 * @Transactional() inside it commits with it, whatever happened to the call. Drizzle and
 * TypeORM on bun:sqlite.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Module,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import * as Drizzle from 'bunavel/drizzle';
import * as TypeOrm from 'bunavel/typeorm';
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { Post, TagSchema, User } from './fixtures/typeorm/entities';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(20) });
  }
}

interface Writer {
  /** One write, a pause (the call aborts meanwhile), then a joined and a nested transaction. */
  outer(pause: number): Promise<void>;
  count(): Promise<number>;
}

async function suite(imports: unknown[], writer: Class<Writer>) {
  @Controller('/w')
  @UseInterceptors(Deadline)
  class Routes {
    private readonly writer = inject(writer);
    @Get('/')
    async run() {
      await this.writer.outer(60);

      return 'ok';
    }
  }
  @Module({ imports: imports as Class[], providers: [writer], controllers: [Routes] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);
  const svc = app.get(writer);

  expect(await svc.count()).toBe(0);
  expect((await app.handle('/w')).status).toBe(503);
  await Bun.sleep(150);
  expect(await svc.count()).toBe(3);
  expect(errors).toEqual([]);
}

const rows = sqliteTable('rows', { id: integer('id').primaryKey(), name: text('name').notNull() });

type Db = BunSQLiteDatabase<{ rows: typeof rows }>;

class DrizzleWriter implements Writer {
  @Drizzle.InjectTransactionHost() readonly host!: Drizzle.DrizzleTransactionHost<Db>;
  private next = 0;
  private write(name: string) {
    return this.host.tx.insert(rows).values({ id: ++this.next, name });
  }
  @Drizzle.Transactional({ cancellable: false })
  async outer(pause: number) {
    await this.write('outer');
    await Bun.sleep(pause);
    await this.joined();
    await this.nested();
  }
  @Drizzle.Transactional()
  async joined() {
    await this.write('joined');
  }
  @Drizzle.Transactional({ propagation: 'nested' })
  async nested() {
    await this.write('nested');
  }
  async count() {
    return (await this.host.db.select().from(rows)).length;
  }
}

class TypeOrmWriter implements Writer {
  @TypeOrm.InjectTransactionHost() readonly host!: TypeOrm.TypeOrmTransactionHost;
  private write(name: string) {
    return this.host.getRepository(User).save({ name });
  }
  @TypeOrm.Transactional({ cancellable: false })
  async outer(pause: number) {
    await this.write('outer');
    await Bun.sleep(pause);
    await this.joined();
    await this.nested();
  }
  @TypeOrm.Transactional()
  async joined() {
    await this.write('joined');
  }
  @TypeOrm.Transactional({ propagation: 'nested' })
  async nested() {
    await this.write('nested');
  }
  count() {
    return this.host.getRepository(User).count();
  }
}

describe('a non-cancellable @Transactional and the ones inside it', () => {
  test('Drizzle on bun:sqlite', async () => {
    const client = new Database(':memory:');

    client.run('create table rows (id integer primary key, name text not null)');
    await suite([Drizzle.DrizzleModule.forRoot({ drizzle, client })], DrizzleWriter);
  });

  test('TypeORM on bun:sqlite', async () => {
    const module = TypeOrm.TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [User, Post, TagSchema],
    });

    await suite([module], TypeOrmWriter);
  });
});
