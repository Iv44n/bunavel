// Spans for queries through bunavel/sql's Bun.sql client on Postgres (TEST_PG_URL) and MySQL
// (TEST_MYSQL_URL): server attributes, error codes, and the statement text Bun sends.
import { afterEach, describe, expect, test } from 'bun:test';
import { isTracedSql, Sql, SqlModule } from 'bunavel/sql';
import { SpanStatusCode, trace } from 'bunavel/telemetry';
import { closeApps, spanApp } from './fixtures/db-spans';

const PG_URL = process.env.TEST_PG_URL;
const MYSQL_URL = process.env.TEST_MYSQL_URL;

if (process.env.TEST_REQUIRE_SERVICES && !(PG_URL && MYSQL_URL))
  throw new Error('TEST_PG_URL and TEST_MYSQL_URL are required when TEST_REQUIRE_SERVICES is set');

afterEach(closeApps);

describe.skipIf(!PG_URL)('bunavel/sql spans (Postgres, TEST_PG_URL)', () => {
  test('server, database, numbered placeholders and the SQLSTATE of a failure', async () => {
    const { app, clientSpans } = await spanApp([SqlModule.forRoot(PG_URL!)]);
    const sql = app.get(Sql);
    const url = new URL(PG_URL!);

    await trace.startActiveSpan('outer', async () => {
      await sql`select ${1}::int as a, ${'x'}::text as b`;
      await expect(sql`select * from no_such_table_dbspans`).rejects.toThrow();
    });
    const [ok, failed] = await clientSpans();

    expect(ok!.attributes['db.system.name']).toBe('postgresql');
    expect(ok!.attributes['db.namespace']).toBe(url.pathname.slice(1));
    expect(ok!.attributes['server.address']).toBe(url.hostname);
    expect(ok!.attributes['server.port']).toBe(Number(url.port || 5432));
    expect(ok!.attributes['db.query.text']).toBe('select $1 ::int as a, $2 ::text as b');
    expect(failed!.attributes['db.response.status_code']).toBe('42P01');
    expect(failed!.status.code).toBe(SpanStatusCode.ERROR);
    expect(JSON.stringify(ok!.attributes)).not.toContain('pw');
  });

  test('a failure records no driver message (it quotes values) unless queryText is raw', async () => {
    const { app, clientSpans } = await spanApp([SqlModule.forRoot(PG_URL!)]);

    await trace.startActiveSpan('outer', async () => {
      await expect(app.get(Sql)`select ${'jane@example.com'}::int`).rejects.toThrow(/jane/);
    });
    const [s] = await clientSpans();

    expect(s!.status.code).toBe(SpanStatusCode.ERROR);
    expect(s!.status.message).toBe('22P02');
    expect(s!.attributes['error.type']).toBe('PostgresError');
    expect(s!.events.map((e) => e.attributes)).toEqual([{ 'exception.type': 'PostgresError' }]);
    expect(JSON.stringify(s)).not.toContain('jane@example.com');

    const raw = await spanApp([SqlModule.forRoot(PG_URL!)], {
      instrument: { db: { queryText: 'raw' } },
    });

    await trace.startActiveSpan('outer', async () => {
      await expect(raw.app.get(Sql)`select ${'jane@example.com'}::int`).rejects.toThrow();
    });
    const [r] = await raw.clientSpans();

    expect(r!.status.message).toContain('jane@example.com');
  });

  test('db.query.text (raw) is what Bun sent, helpers expanded and placeholders numbered', async () => {
    const { app, clientSpans } = await spanApp([SqlModule.forRoot(PG_URL!)], {
      instrument: { db: { queryText: 'raw' } },
    });
    const sql = app.get(Sql);
    const sent: string[] = [];
    const run = async (q: Promise<unknown>) =>
      sent.push(((await q) as { statement: { string: string } }).statement.string);

    await sql`create table if not exists dbspans_hx (id int primary key, name text, email text)`;
    await trace.startActiveSpan('outer', async () => {
      const row = { id: 1, name: 'a', email: 'b' };

      await run(sql`insert into dbspans_hx ${sql(row)}`);
      await run(sql`insert into dbspans_hx ${sql({ ...row, id: 10 }, 'id', 'name')}`);
      await run(
        sql`insert into dbspans_hx ${sql([
          { ...row, id: 2 },
          { ...row, id: 3 },
        ])}`,
      );
      // The mode comes from the keyword nearest before each helper, as Bun decides it.
      await run(
        sql`insert into dbspans_hx ${sql(row)} on conflict (id) do update set ${sql({ name: 'u' })}`,
      );
      await run(
        sql`insert into dbspans_hx ${sql(row)} on conflict (id) do update ${sql({ name: 'v' })}`,
      );
      await run(sql`update dbspans_hx ${sql({ name: 'w' })} where id = ${1}`);
      await run(sql`with x as (select 1) insert into dbspans_hx ${sql({ ...row, id: 4 })}`);
      await run(sql`/* why */ insert into dbspans_hx ${sql({ ...row, id: 5 })}`);
      await run(sql`explain insert into dbspans_hx ${sql({ ...row, id: 6 })}`);
      // Undefined: a column no row defines is left out, else a NULL parameter.
      await run(sql`insert into dbspans_hx ${sql({ id: 7, name: undefined, email: 'e' })}`);
      await run(
        sql`insert into dbspans_hx ${sql([
          { id: 8, name: undefined, email: 'e' },
          { id: 9, name: 'n', email: undefined },
        ])}`,
      );
      await run(sql`update dbspans_hx set ${sql({ name: undefined, email: 'f' })} where id = ${1}`);
      await run(sql`select ${sql('dbspans_hx.id')} from dbspans_hx where id = ${1}`);
      await run(sql`update dbspans_hx set ${sql({ name: 'z', email: 'y' })} where id = ${1}`);
      await run(sql`select * from dbspans_hx where id in ${sql([1, 2, 3])} and name = ${'a'}`);
      await run(sql`select * from dbspans_hx where id in ${sql([{ id: 1 }, { id: 2 }], 'id')}`);
      await run(
        sql`select * from ${sql('dbspans_hx')} where id = ${1}::int ${sql`and ${'a'} = ${'a'}`}`,
      );
    });
    const texts = (await clientSpans()).map((s) => s.attributes['db.query.text']);

    await sql`drop table dbspans_hx`;
    expect(texts).toEqual(sent);
  });

  test('a reserved connection is traced, and released (or disposed) as Bun’s', async () => {
    const { app, clientSpans } = await spanApp([SqlModule.forRoot(PG_URL!)]);
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      const reserved = await sql.reserve();

      expect(isTracedSql(reserved)).toBe(true);
      await reserved`select 1 as reserved`;
      reserved.release();

      {
        using disposed = await sql.reserve();

        await disposed`select 2 as disposed`;
      }
    });
    expect((await clientSpans()).map((s) => s.attributes['db.query.text'])).toEqual([
      'select ? as reserved',
      'select ? as disposed',
    ]);
  });
});

describe.skipIf(!MYSQL_URL)('bunavel/sql spans (MySQL, TEST_MYSQL_URL)', () => {
  test('backticked identifiers survive sanitizing; a failure carries the error number', async () => {
    const { app, clientSpans } = await spanApp([SqlModule.forRoot(MYSQL_URL!)]);
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      await sql`select ${1} as a from ${sql('information_schema.tables')} limit ${1}`;
      await expect(sql`select * from no_such_table_dbspans`).rejects.toThrow();
    });
    const [ok, failed] = await clientSpans();

    expect(ok!.attributes['db.system.name']).toBe('mysql');
    expect(ok!.name).toBe('SELECT information_schema.tables');
    expect(ok!.attributes['db.query.text']).toBe(
      'select ?  as a from `information_schema`.`tables` limit ? ',
    );
    expect(failed!.attributes['db.response.status_code']).toBe('1146');
    expect(failed!.status.code).toBe(SpanStatusCode.ERROR);
  });
});
