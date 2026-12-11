import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import { describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';
import {
  Bunavel,
  Sse,
  UploadedFile,
  requestId,
  Catch,
  ConflictException,
  Controller,
  Get,
  HttpException,
  Module,
  Post,
  UseFilters,
  classifySqlError,
  inject,
  sqlErrors,
  validationErrors,
  type Application,
  type Context,
  type Ctx,
  type ErrorMapper,
} from 'bunavel';
import { Sql, SqlModule } from 'bunavel/sql';

/** Captures real errors from Bun.sql (SQLite) for each constraint kind. */
async function sqliteErrors() {
  const sql = new SQL({ adapter: 'sqlite', filename: ':memory:' });

  await sql`pragma foreign_keys = on`;
  await sql`create table p (id integer primary key)`;
  await sql`create table t (id integer primary key, email text unique, name text not null,
    age int check (age > 0), pid int references p(id))`;
  await sql`create table s (n integer) strict`;
  await sql`insert into p values (1)`;
  await sql`insert into t values (1, 'a', 'n', 1, 1)`;

  const fail = async (q: () => Promise<unknown>) => {
    try {
      await q();
    } catch (error) {
      return error;
    }

    throw new Error('expected the query to fail');
  };

  const errors = {
    primaryKey: await fail(() => sql`insert into t values (1, 'b', 'n', 1, 1)`),
    unique: await fail(() => sql`insert into t values (2, 'a', 'n', 1, 1)`),
    notNull: await fail(() => sql`insert into t values (3, 'c', null, 1, 1)`),
    check: await fail(() => sql`insert into t values (4, 'd', 'n', -1, 1)`),
    foreignKey: await fail(() => sql`insert into t values (5, 'e', 'n', 1, 99)`),
    datatype: await fail(() => sql`insert into s values ('abc')`),
    syntax: await fail(() => sql`selec 1`),
  };

  await sql.close();

  return errors;
}

describe('classifySqlError', () => {
  test('real Bun.sql SQLite errors', async () => {
    const e = await sqliteErrors();

    expect(e.unique).toBeInstanceOf(SQL.SQLiteError);
    expect(classifySqlError(e.primaryKey)).toBe('unique');
    expect(classifySqlError(e.unique)).toBe('unique');
    expect(classifySqlError(e.notNull)).toBe('notNull');
    expect(classifySqlError(e.check)).toBe('check');
    expect(classifySqlError(e.foreignKey)).toBe('foreignKey');
    expect(classifySqlError(e.datatype)).toBe('invalidValue');
    expect(classifySqlError(e.syntax)).toBeUndefined();
  });

  test('real bun:sqlite errors', () => {
    const db = new Database(':memory:');

    db.run('create table u (id integer primary key, n text not null)');
    db.run("insert into u values (1, 'x')");

    const fail = (q: string) => {
      try {
        db.run(q);
      } catch (error) {
        return error;
      }
    };

    expect(classifySqlError(fail("insert into u values (1, 'y')"))).toBe('unique');
    expect(classifySqlError(fail('insert into u values (2, null)'))).toBe('notNull');
    expect(classifySqlError(fail('selec 1'))).toBeUndefined();
    db.close();
  });

  test('Postgres SQLSTATEs (errors as Bun builds them)', () => {
    const pg = (errno: string, detail?: string) =>
      new SQL.PostgresError('x', { code: 'ERR_POSTGRES_SERVER_ERROR', errno, detail });

    expect(classifySqlError(pg('23505'))).toBe('unique');
    expect(classifySqlError(pg('23502'))).toBe('notNull');
    expect(classifySqlError(pg('23514'))).toBe('check');
    expect(classifySqlError(pg('23001'))).toBe('foreignKey');
    expect(classifySqlError(pg('23P01'))).toBe('exclusion');
    expect(classifySqlError(pg('22P02'))).toBe('invalidValue');
    expect(classifySqlError(pg('22001'))).toBe('invalidValue');
    expect(classifySqlError(pg('23503', 'Key (id)=(1) is still referenced from table "c".'))).toBe(
      'foreignKey',
    );
    expect(classifySqlError(pg('23503', 'Key (pid)=(99) is not present in table "p".'))).toBe(
      'missingReference',
    );
    expect(classifySqlError(pg('42601'))).toBeUndefined();
    expect(
      classifySqlError(new SQL.PostgresError('closed', { code: 'ERR_POSTGRES_CONNECTION_CLOSED' })),
    ).toBeUndefined();
  });

  test('MySQL error numbers (errors as Bun builds them)', () => {
    const my = (errno: number) =>
      new SQL.MySQLError('x', { code: 'ERR_MYSQL_SERVER_ERROR', errno, sqlState: '23000' });

    expect(classifySqlError(my(1062))).toBe('unique');
    expect(classifySqlError(my(1451))).toBe('foreignKey');
    expect(classifySqlError(my(1452))).toBe('missingReference');
    expect(classifySqlError(my(1048))).toBe('notNull');
    expect(classifySqlError(my(3819))).toBe('check');
    expect(classifySqlError(my(4025))).toBe('check'); // MariaDB
    expect(classifySqlError(my(1406))).toBe('invalidValue');
    expect(classifySqlError(my(1064))).toBeUndefined();
  });

  test('anything else is not a SQL error', () => {
    expect(classifySqlError(new Error('SQLITE_CONSTRAINT_UNIQUE'))).toBeUndefined();
    expect(classifySqlError({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBeUndefined();
    expect(classifySqlError(null)).toBeUndefined();
    expect(classifySqlError('23505')).toBeUndefined();
  });
});

class UsersRepo {
  private readonly sql = inject(Sql);
  async init() {
    await this.sql`pragma foreign_keys = on`;
    await this.sql`create table teams (id integer primary key)`;
    await this.sql`create table users (id integer primary key, email text unique not null,
      age int check (age >= 0), team int references teams(id))`;
    await this.sql`insert into teams values (1)`;
  }
  create(user: { id: number; email: string | null; age?: number; team?: number }) {
    return this.sql`insert into users (id, email, age, team)
      values (${user.id}, ${user.email}, ${user.age ?? 0}, ${user.team ?? 1})`;
  }
}

const Body = z.object({
  id: z.number(),
  email: z.string().nullable(),
  age: z.number().optional(),
  team: z.number().optional(),
});

@Controller('/users')
class UsersController {
  private readonly repo = inject(UsersRepo);

  @Post('/', { body: Body })
  async create(ctx: Ctx<'/', { body: typeof Body }>) {
    await this.repo.create(ctx.body);

    return { created: ctx.body.id };
  }

  @Post('/raw')
  async raw(ctx: Ctx<'/raw'>) {
    // No schema: the handler reads the body itself.
    const body = (await ctx.readBody()) as { id: number };

    return { id: body.id };
  }

  @Post('/parse')
  async parse(ctx: Ctx<'/parse'>) {
    // Validation in the handler, outside the route schema.
    const body = Body.parse(await ctx.readBody());

    return { id: body.id };
  }

  @Get('/boom')
  boom() {
    throw new Error('internal detail: password=hunter2');
  }
}

async function usersApp(setup?: (app: Application) => void): Promise<Application> {
  @Module({
    imports: [SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' })],
    providers: [UsersRepo],
    controllers: [UsersController],
  })
  class M {}
  const app = await Bunavel.create(M);

  await app.get(UsersRepo).init();
  setup?.(app);

  return app;
}

const post = (path: string, body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

describe('SQL errors → HTTP (default mapping, real SQLite through SqlModule)', () => {
  test('unique violation → 409 with a generic message', async () => {
    const app = await usersApp();

    expect((await app.handle('/users', post('/users', { id: 1, email: 'a@x' }))).status).toBe(200);
    const dup = await app.handle('/users', post('/users', { id: 2, email: 'a@x' }));

    expect(dup.status).toBe(409);
    const body = await dup.json();

    expect(body).toEqual({ statusCode: 409, message: 'Already exists' });
    expect(JSON.stringify(body)).not.toContain('users.email');
    const pk = await app.handle('/users', post('/users', { id: 1, email: 'b@x' }));

    expect(pk.status).toBe(409);
  });

  test('foreign key → 409; not-null and check → 422', async () => {
    const app = await usersApp();
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const fk = await app.handle('/users', post('/users', { id: 1, email: 'a', team: 99 }));

      expect(fk.status).toBe(409);
      expect(await fk.json()).toEqual({
        statusCode: 409,
        message: 'Conflicts with related records',
      });
      const nn = await app.handle('/users', post('/users', { id: 2, email: null }));

      expect(nn.status).toBe(422);
      expect(await nn.json()).toEqual({ statusCode: 422, message: 'Missing required value' });
      const check = await app.handle('/users', post('/users', { id: 3, email: 'c', age: -1 }));

      expect(check.status).toBe(422);
      expect(await check.json()).toEqual({ statusCode: 422, message: 'Value not allowed' });
      // Likely bugs (not-null, check) warn by default; the foreign-key conflict stays quiet.
      const lines = warn.mock.calls.map((c) => String(c[0]));

      expect(lines).toEqual([
        '[bunavel] Database rejected a value (notNull) in POST /users, answered 422; this usually means missing validation:',
        '[bunavel] Database rejected a value (check) in POST /users, answered 422; this usually means missing validation:',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test('onMappedError receives the original, the mapped exception, ctx and kind', async () => {
    const seen: Array<[string, number, string, string | undefined]> = [];
    const app = await usersApp((a) =>
      a.mapErrors(
        sqlErrors({
          onMappedError: (original, mapped, ctx, kind) =>
            seen.push([kind, mapped.status, ctx.route.path, classifySqlError(original)]),
        }),
      ),
    );
    const warn = spyOn(console, 'warn');

    try {
      await app.handle('/users', post('/users', { id: 1, email: 'a' }));
      await app.handle('/users', post('/users', { id: 2, email: 'a' }));
      await app.handle('/users', post('/users', { id: 3, email: null }));
      expect(seen).toEqual([
        ['unique', 409, '/users', 'unique'],
        ['notNull', 422, '/users', 'notNull'],
      ]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('mapped errors are not logged as unhandled; other errors still are, without leaking', async () => {
    const app = await usersApp();
    const logged: unknown[] = [];

    app.onUnhandledError = (error) => logged.push(error);
    await app.handle('/users', post('/users', { id: 1, email: 'a' }));
    await app.handle('/users', post('/users', { id: 2, email: 'a' }));
    expect(logged).toEqual([]);
    const boom = await app.handle('/users/boom');

    expect(boom.status).toBe(500);
    expect(await boom.text()).not.toContain('hunter2');
    expect(logged.length).toBe(1);
  });

  test('expose: true adds the database details (for development)', async () => {
    const app = await usersApp((a) => a.mapErrors(sqlErrors({ expose: true })));

    await app.handle('/users', post('/users', { id: 1, email: 'a' }));
    const dup = await app.handle('/users', post('/users', { id: 2, email: 'a' }));

    expect(await dup.json()).toEqual({
      statusCode: 409,
      message: 'Already exists',
      detail: 'UNIQUE constraint failed: users.email',
      code: 'SQLITE_CONSTRAINT_UNIQUE',
      errno: 2067,
    });
  });

  test('responses can be overridden per kind; your sqlErrors() replaces the default', async () => {
    const app = await usersApp((a) =>
      a.mapErrors(
        sqlErrors({ responses: { foreignKey: { status: 422 }, unique: { message: 'Taken' } } }),
      ),
    );
    const fk = await app.handle('/users', post('/users', { id: 1, email: 'a', team: 99 }));

    expect(fk.status).toBe(422);
    expect(((await fk.json()) as { message: string }).message).toBe(
      'Conflicts with related records',
    );
    await app.handle('/users', post('/users', { id: 2, email: 'b' }));
    const dup = await app.handle('/users', post('/users', { id: 3, email: 'b' }));

    expect(await dup.json()).toEqual({ statusCode: 409, message: 'Taken' });
  });

  test('disableDefaultErrorMappings() turns the SQL mapping off', async () => {
    const app = await usersApp((a) => a.disableDefaultErrorMappings());

    app.onUnhandledError = () => {};

    await app.handle('/users', post('/users', { id: 1, email: 'a' }));
    const dup = await app.handle('/users', post('/users', { id: 2, email: 'a' }));

    expect(dup.status).toBe(500);
  });

  test('exception filters see the mapped HttpException; @Catch of the raw type gets the raw error', async () => {
    @Catch(HttpException)
    class Shape {
      catch(error: HttpException) {
        return Response.json({ shaped: error.status, cause: classifySqlError(error.cause) });
      }
    }
    const app = await usersApp((a) => a.useGlobalFilters(Shape));

    await app.handle('/users', post('/users', { id: 1, email: 'a' }));
    const dup = await app.handle('/users', post('/users', { id: 2, email: 'a' }));

    expect(await dup.json()).toEqual({ shaped: 409, cause: 'unique' });

    @Catch(SQL.SQLiteError)
    class RawSqlite {
      catch(error: InstanceType<typeof SQL.SQLiteError>) {
        return Response.json({ raw: error.code }, { status: 503 });
      }
    }
    const raw = await usersApp((a) => a.useGlobalFilters(RawSqlite));

    await raw.handle('/users', post('/users', { id: 1, email: 'a' }));
    const res = await raw.handle('/users', post('/users', { id: 2, email: 'a' }));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ raw: 'SQLITE_CONSTRAINT_UNIQUE' });
  });

  test('a catch-all filter receives the mapped exception', async () => {
    @Catch()
    class All {
      catch(error: unknown) {
        return Response.json({ isHttp: error instanceof HttpException }, { status: 299 });
      }
    }
    const app = await usersApp((a) => a.useGlobalFilters(All));

    await app.handle('/users', post('/users', { id: 1, email: 'a' }));
    expect(
      await (await app.handle('/users', post('/users', { id: 2, email: 'a' }))).json(),
    ).toEqual({ isHttp: true });
  });
});

describe('custom mappers', () => {
  class OutOfStock extends Error {}

  @Controller('/shop')
  class Shop {
    @Get('/buy')
    buy() {
      throw new OutOfStock('sku 42');
    }

    @Get('/filtered')
    @UseFilters({
      catch: (e: unknown) => new Response(`method filter: ${(e as Error).name}`, { status: 418 }),
    })
    filtered() {
      throw new OutOfStock('sku 42');
    }

    @Get('/other')
    other() {
      throw new TypeError('nope');
    }
  }

  const mapper: ErrorMapper = (error) =>
    error instanceof OutOfStock ? new ConflictException('Out of stock') : undefined;

  async function shop(...mappers: ErrorMapper[]) {
    @Module({ controllers: [Shop] })
    class M {}
    const app = await Bunavel.create(M);

    app.onUnhandledError = () => {};

    return app.mapErrors(...mappers);
  }

  test('map a domain error to a status', async () => {
    const app = await shop(mapper);
    const res = await app.handle('/shop/buy');

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ statusCode: 409, message: 'Out of stock' });
    expect((await app.handle('/shop/other')).status).toBe(500);
  });

  test('the first mapper that answers wins; the rest are skipped', async () => {
    const seen: string[] = [];
    const app = await shop(
      () => {
        seen.push('first');

        return undefined;
      },
      mapper,
      () => {
        seen.push('third');

        return new HttpException(410, 'Gone');
      },
    );

    expect((await app.handle('/shop/buy')).status).toBe(409);
    expect(seen).toEqual(['first']);
  });

  test('a mapper result that is not an HttpException is ignored', async () => {
    const app = await shop(
      (() => new Error('not http')) as unknown as ErrorMapper,
      (() => new Response('nope', { status: 418 })) as unknown as ErrorMapper,
      mapper,
    );

    expect((await app.handle('/shop/buy')).status).toBe(409);
  });

  test('a mapper that throws ends in a 500, not a crash', async () => {
    const app = await shop(() => {
      throw new Error('mapper bug');
    });

    expect((await app.handle('/shop/buy')).status).toBe(500);
  });

  test('a catch-all method filter gets the mapped exception', async () => {
    const app = await shop(mapper);
    const res = await app.handle('/shop/filtered');

    expect(await res.text()).toBe('method filter: ConflictException');
  });

  test('mapErrors() after boot is an error', async () => {
    const app = await shop();

    await app.init();
    expect(() => app.mapErrors(mapper)).toThrow(/before listen/);
    expect(() => app.disableDefaultErrorMappings()).toThrow(/before listen/);
  });

  test('errors from middleware are mapped too', async () => {
    @Module({ controllers: [Shop] })
    class M {}
    const app = await Bunavel.create(M);

    app.use(() => {
      throw new OutOfStock('x');
    });
    app.mapErrors(mapper);
    expect((await app.handle('/shop/other')).status).toBe(409);
    expect((await app.handle('/no-such-route')).status).toBe(409);
  });
});

describe('malformed bodies and validation', () => {
  test('a body already consumed by middleware is a logged 500, not a 400', async () => {
    const app = await usersApp((a) =>
      a.use(async (ctx, next) => {
        await ctx.req.text(); // wrong: should be ctx.readBody()

        return next();
      }),
    );
    const logged: unknown[] = [];

    app.onUnhandledError = (e) => logged.push(e);
    const res = await app.handle('/users/raw', post('/users/raw', { id: 1 }));

    expect(res.status).toBe(500);
    expect(String(logged[0])).toContain('already read');
  });

  test('malformed JSON → 400, with or without a body schema', async () => {
    const app = await usersApp();
    const logged: unknown[] = [];

    app.onUnhandledError = (e) => logged.push(e);
    const withSchema = await app.handle('/users', post('/users', '{"id": 1,'));

    expect(withSchema.status).toBe(400);
    expect(await withSchema.json()).toEqual({ statusCode: 400, message: 'Malformed request body' });
    const raw = await app.handle('/users/raw', post('/users/raw', '{oops'));

    expect(raw.status).toBe(400);
    const body = await raw.text();

    expect(body).toBe('{"statusCode":400,"message":"Malformed request body"}');
    expect(logged).toEqual([]);
  });

  test('an empty JSON body is malformed too', async () => {
    const app = await usersApp();
    const res = await app.handle('/users/raw', post('/users/raw', ''));

    expect(res.status).toBe(400);
  });

  test('validation errors thrown in handlers are 500 unless validationErrors() is on', async () => {
    const off = await usersApp();

    off.onUnhandledError = () => {};

    expect((await off.handle('/users/parse', post('/users/parse', { id: 'x' }))).status).toBe(500);

    const on = await usersApp((a) => a.mapErrors(validationErrors()));
    const res = await on.handle('/users/parse', post('/users/parse', { id: 'x', email: null }));

    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string; issues: unknown[] };

    expect(body.message).toBe('Validation failed');
    expect(body.issues).toEqual([{ path: 'id', message: expect.any(String) }]);
  });

  test('validationErrors() leaves other errors with an `issues` field alone', async () => {
    const mapper = validationErrors();
    const ctx = {} as Context;

    expect(mapper({ issues: 'not an array' }, ctx)).toBeUndefined();
    expect(mapper({ issues: [] }, ctx)).toBeUndefined();
    expect(mapper({ issues: [{ code: 1 }] }, ctx)).toBeUndefined();
    expect(mapper(new ConflictException(), ctx)).toBeUndefined();
    const mapped = mapper({ issues: [{ message: 'bad', path: ['a', { key: 0 }] }] }, ctx);

    expect(mapped?.body).toEqual({
      message: 'Validation failed',
      issues: [{ path: 'a.0', message: 'bad' }],
    });
  });

  test('route schema validation is unchanged (400 with `in`)', async () => {
    const app = await usersApp();
    const res = await app.handle('/users', post('/users', { id: 'x', email: null }));

    expect(res.status).toBe(400);
    expect(((await res.json()) as { issues: Array<{ in: string }> }).issues[0]!.in).toBe('body');
  });
});

describe('HttpException options', () => {
  test('headers and cause', () => {
    const cause = new Error('root');
    const e = new HttpException(503, 'Busy', { headers: { 'retry-after': '5' }, cause });

    expect(e.cause).toBe(cause);
    const res = e.toResponse();

    expect(res.headers.get('retry-after')).toBe('5');
    expect(res.status).toBe(503);
    const c = new ConflictException('Taken', { headers: { 'x-a': '1' } });

    expect(c.toResponse().headers.get('x-a')).toBe('1');
  });

  test('the default unhandled-error log includes the request id', async () => {
    @Controller('/x')
    class X {
      @Get('/')
      boom() {
        throw new Error('boom');
      }
    }
    @Module({ controllers: [X] })
    class M {}
    const app = await Bunavel.create(M);

    app.use(requestId());
    const error = spyOn(console, 'error').mockImplementation(() => {});

    try {
      await app.handle('/x', { headers: { 'x-request-id': 'req-123' } });
      expect(String(error.mock.calls[0]?.[0])).toBe(
        '[bunavel] Unhandled error in GET /x [req-123]:',
      );
    } finally {
      error.mockRestore();
    }
  });
});

const PG_URL = process.env.TEST_PG_URL;

describe.skipIf(!PG_URL)('SQL errors → HTTP against a real Postgres', () => {
  test('unique, foreign key (both directions), not-null, check and invalid input', async () => {
    const sql = new SQL(PG_URL!);
    const t = `bunavel_${Bun.randomUUIDv7().replaceAll('-', '').slice(-12)}`;
    const parent = sql(`${t}_p`);
    const child = sql(`${t}_c`);

    const fail = async (q: () => Promise<unknown>) => {
      try {
        await q();
      } catch (error) {
        return error;
      }
    };

    try {
      await sql`create table ${parent} (id int primary key)`;
      await sql`create table ${child} (id int primary key, email text unique, name text not null,
        age int check (age > 0), pid int references ${parent}(id), u uuid)`;
      await sql`insert into ${parent} values (1)`;
      await sql`insert into ${child} (id, email, name, age, pid) values (1, 'a', 'n', 1, 1)`;
      const kind = async (q: () => Promise<unknown>) => classifySqlError(await fail(q));

      expect(
        await kind(() => sql`insert into ${child} (id, email, name) values (2, 'a', 'n')`),
      ).toBe('unique');
      expect(await kind(() => sql`insert into ${child} (id, name, pid) values (3, 'n', 99)`)).toBe(
        'missingReference',
      );
      expect(await kind(() => sql`delete from ${parent} where id = 1`)).toBe('foreignKey');
      expect(await kind(() => sql`insert into ${child} (id, name) values (4, null)`)).toBe(
        'notNull',
      );
      expect(await kind(() => sql`insert into ${child} (id, name, age) values (5, 'n', -1)`)).toBe(
        'check',
      );
      expect(await kind(() => sql`select * from ${child} where u = ${'nope'}`)).toBe(
        'invalidValue',
      );
      const mapped = sqlErrors({ onMappedError: () => {} })(
        await fail(() => sql`insert into ${child} (id, name, pid) values (6, 'n', 99)`),
        {} as Context,
      );

      expect(mapped?.status).toBe(422);
      expect(mapped?.body).toEqual({ message: 'Related record not found' });
    } finally {
      await sql`drop table if exists ${child}, ${parent}`.catch(() => {});
      await sql.close();
    }
  });
});

describe('body errors keep their own status alongside mapping', () => {
  const Files = { doc: UploadedFile() };

  @Controller('/b')
  class B {
    @Post('/limited', { maxBodySize: 8 })
    async limited(ctx: Ctx<'/limited'>) {
      return { body: await ctx.readBody() };
    }

    @Post('/upload', { files: Files })
    upload(ctx: Ctx<'/upload', { files: typeof Files }>) {
      return { size: ctx.files.doc.size };
    }

    @Post('/form')
    async form(ctx: Ctx<'/form'>) {
      return { n: [...(await ctx.formData()).keys()].length };
    }

    @Sse('/events')
    async *events(ctx: Ctx<'/events'>) {
      ctx.header('x-from-ctx', '1');
      yield { data: 'one' };
    }
  }

  async function bApp(consume = false) {
    @Module({ controllers: [B] })
    class M {}
    const app = await Bunavel.create(M);
    const logged: unknown[] = [];

    app.onUnhandledError = (e) => logged.push(e);
    app.use(requestId());

    if (consume)
      app.use(async (ctx, next) => {
        await ctx.req.text();

        return next();
      });

    return { app, logged };
  }

  test('a chunked body over the route limit stays 413', async () => {
    const { app } = await bApp();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('0123456789abcdef'));
        c.close();
      },
    });
    const res = await app.handle('/b/limited', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body,
    });

    expect(res.status).toBe(413);
  });

  test('a malformed multipart body is a 400; a body consumed by middleware a logged 500', async () => {
    const { app } = await bApp();
    const bad = {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=B' },
      body: 'garbage',
    };
    const upload = await app.handle('/b/upload', bad);

    expect(upload.status).toBe(400);
    expect(((await upload.json()) as { message: string }).message).toBe('Malformed multipart body');
    expect((await app.handle('/b/form', bad)).status).toBe(400);

    const consumed = await bApp(true);
    const form = new FormData();

    form.append('doc', new File(['x'], 'a.txt'));
    const res = await consumed.app.handle('/b/upload', { method: 'POST', body: form });

    expect(res.status).toBe(500);
    expect(String(consumed.logged[0])).toContain('already read');
    const res2 = await consumed.app.handle('/b/form', { method: 'POST', body: new FormData() });

    expect(res2.status).toBe(500);
  });

  test('SSE streams keep working with request ids and ctx.header()', async () => {
    const { app } = await bApp();
    const res = await app.handle('/b/events', { headers: { 'x-request-id': 'sse-1' } });

    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-request-id')).toBe('sse-1');
    expect(await res.text()).toContain('data: one');
  });
});
