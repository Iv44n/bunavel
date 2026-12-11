import { describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, Post, inject, type Ctx } from 'bunavel';
import { z } from 'zod';
import { Sql, SqlModule } from 'bunavel/sql';
import { listenLocal } from './fixtures/listen';

const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

class TodoRepo {
  private readonly sql = inject(Sql);
  async init() {
    await this.sql`create table if not exists todos (id integer primary key, title text not null)`;
  }
  async add(id: number, title: string) {
    await this.sql`insert into todos ${this.sql({ id, title })}`;
  }
  async all(): Promise<Array<{ id: number; title: string }>> {
    return this.sql`select id, title from todos order by id`;
  }
}

describe('SqlModule (sqlite :memory:)', () => {
  test('injects Bun.sql, runs queries and transactions, closes on shutdown', async () => {
    @Module({
      imports: [SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' })],
      providers: [TodoRepo],
    })
    class M {}
    const app = await Bunavel.create(M);
    const repo = app.get(TodoRepo);

    await repo.init();
    await repo.add(1, 'write tests');

    const sql = app.get(Sql);

    await expect(
      sql.begin(async (tx) => {
        await tx`insert into todos (id, title) values (2, 'rolled back')`;
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await repo.all()).toEqual([{ id: 1, title: 'write tests' }]);

    expect(await app.get(SqlModule.manager()).check()).toMatchObject({
      name: 'default',
      status: 'up',
    });
    await app.close();
    expect(await app.get(SqlModule.manager()).check()).toMatchObject({ status: 'down' });
  });

  test('named connections are separate', async () => {
    const ANALYTICS = SqlModule.token('analytics');

    @Module({
      imports: [
        SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' }),
        SqlModule.forRoot({ name: 'analytics', adapter: 'sqlite', filename: ':memory:' }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    await app.get(Sql)`create table a (x int)`;
    const rows = await app.get(ANALYTICS)`select name from sqlite_master where type = 'table'`;

    expect(rows).toEqual([]);
    await app.close();
  });

  test('forRootAsync reads options from another provider', async () => {
    class DbConfig {
      filename = ':memory:';
    }
    @Module({ providers: [DbConfig], exports: [DbConfig] })
    class ConfigM {}
    @Module({
      imports: [
        SqlModule.forRootAsync({
          imports: [ConfigM],
          inject: [DbConfig],
          useFactory: (c: DbConfig) => ({ adapter: 'sqlite', filename: c.filename }),
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect(await app.get(Sql)`select 1 as one`).toEqual([{ one: 1 }]);
    await app.close();
  });

  test('closeTimeout is honored from both forRoot and a forRootAsync factory', async () => {
    @Module({
      imports: [
        SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:', closeTimeout: 2 }),
        SqlModule.forRootAsync({
          name: 'async',
          useFactory: async () => ({ adapter: 'sqlite', filename: ':memory:', closeTimeout: 9 }),
        }),
        SqlModule.forRoot({ name: 'defaulted', adapter: 'sqlite', filename: ':memory:' }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect(app.get(SqlModule.manager()).closeTimeout).toBe(2);
    expect(app.get(SqlModule.manager('async')).closeTimeout).toBe(9);
    expect(app.get(SqlModule.manager('defaulted')).closeTimeout).toBe(5);
    await app.close();
  });

  test('a bad connection fails at boot with a clear error', async () => {
    @Module({
      imports: [
        SqlModule.forRoot({
          url: 'postgres://nobody:wrong@127.0.0.1:1/none',
          connectionTimeout: 1,
        }),
      ],
    })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(/SqlModule: could not connect/);
  });
});

describe.skipIf(!PG_URL)('SqlModule (postgres via TEST_PG_URL)', () => {
  const CreateTodo = z.object({ title: z.string().min(1) });

  @Controller('/todos')
  class TodosController {
    private readonly sql = inject(Sql);

    @Post('/', { body: CreateTodo })
    async create(ctx: Ctx<'/', { body: typeof CreateTodo }>) {
      const [row] = await this
        .sql`insert into bunavel_todos ${this.sql(ctx.body)} returning id, title`;

      ctx.status(201);

      return row;
    }

    @Get('/')
    list() {
      return this.sql`select id, title from bunavel_todos order by id`;
    }
  }

  test('end to end through a controller, using a temp table', async () => {
    // max: 1 keeps every query on one connection, so the TEMP table is visible to all of them
    // and disappears when the pool closes. Nothing persists in the database.
    @Module({
      imports: [SqlModule.forRoot({ url: PG_URL!, max: 1 })],
      controllers: [TodosController],
    })
    class M {}
    const app = await Bunavel.create(M);

    await app.get(
      Sql,
    )`create temp table bunavel_todos (id serial primary key, title text not null)`;
    const server = await listenLocal(app, { reusePort: false });

    const res = await fetch(new URL('/todos', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'ship bunavel' }),
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 1, title: 'ship bunavel' });
    expect(await (await fetch(new URL('/todos', server.url))).json()).toEqual([
      { id: 1, title: 'ship bunavel' },
    ]);
    await app.close();
  });
});
