// Spans for queries through bunavel/sql's Bun.sql client, on SQLite in memory (Postgres and
// MySQL: telemetry-db-sql-servers.test.ts). The tracer nests them under the active span and records no values.
import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Instrumentation } from '../packages/core/src/internal';
import { isTracedSql, Sql, SqlModule, traceSql } from 'bunavel/sql';
import { SpanStatusCode, trace } from 'bunavel/telemetry';
import { closeApps, plainApp, spanApp } from './fixtures/db-spans';

const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

afterEach(closeApps);

const sqlite = () => SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' });

async function seeded(sql: Sql): Promise<void> {
  await sql`create table users (id integer primary key, email text not null)`;
  await sql`insert into users ${sql({ id: 1, email: 'secret@example.com' })}`;
}

describe('bunavel/sql spans (SQLite)', () => {
  test('a tagged query is a CLIENT span under the active span, named by its summary', async () => {
    const { app, clientSpans } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    await seeded(sql);
    let outer: string | undefined;

    await trace.startActiveSpan('outer', async (span) => {
      outer = span?.spanId;
      const email = 'secret@example.com';

      await sql`select id from users where email = ${email} and id > 0`;
    });
    const spans = await clientSpans();

    // The seeding ran outside any traced call: no spans (requireParent).
    expect(spans).toHaveLength(1);
    const s = spans[0]!;

    expect(s.name).toBe('SELECT users');
    expect(s.parentSpanId).toBe(outer!);
    expect(s.attributes['db.system.name']).toBe('sqlite');
    expect(s.attributes['db.query.summary']).toBe('SELECT users');
    expect(s.attributes['db.query.text']).toBe('select id from users where email = ?  and id > ?');
    expect(s.attributes['server.address']).toBeUndefined();
    expect(JSON.stringify(s.attributes)).not.toContain('secret');
  });

  test('fragments, helpers, unsafe(), transactions and savepoints are traced', async () => {
    const { app, clientSpans } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    await seeded(sql);
    await trace.startActiveSpan('outer', async () => {
      const filter = sql`where id = ${1}`;

      await sql`select email from ${sql('users')} ${filter}`;
      await sql.unsafe("update users set email = 'x@example.com' where id = ?", [1]);
      await sql.begin(async (tx) => {
        expect(isTracedSql(tx)).toBe(true);
        await tx`insert into users (id, email) values (${2}, ${'b@example.com'})`;
        await tx.savepoint(async (sp) => {
          await sp`delete from users where id = ${2}`;
        });
      });
    });
    const spans = await clientSpans();
    const texts = spans.map((s) => s.attributes['db.query.text']);

    expect(spans.map((s) => s.name)).toEqual([
      'SELECT users',
      'UPDATE users',
      'INSERT users',
      'DELETE users',
    ]);
    expect(texts[0]).toBe('select email from `users` where id = ? ');
    // The literal written into the text is sanitized too.
    expect(texts[1]).toBe('update users set email = ? where id = ?');
  });

  test('a fragment used twice is written twice; unsafe() fragments as their text', async () => {
    const { app, clientSpans } = await spanApp([SqlModule.forRoot(PG_URL ?? ':memory:')]);
    const sql = app.get(Sql);
    const pg = PG_URL !== undefined;

    await trace.startActiveSpan('outer', async () => {
      const one = sql`${1}`;

      await sql`select ${one} as a, ${one} as b, ${2} as c`;
      await sql`${sql.unsafe('select 7 as n from ')}${sql('pg_class')} limit ${1}`.catch(() => {});
    });
    const [twice, unsafe] = await clientSpans();

    expect(twice!.attributes['db.query.text']).toBe(
      pg ? 'select $1  as a, $2  as b, $3  as c' : 'select ?  as a, ?  as b, ?  as c',
    );
    expect(unsafe!.name).toBe('SELECT pg_class');
    expect(unsafe!.attributes['db.query.text']).toBe(
      pg ? 'select ? as n from "pg_class" limit $1 ' : 'select ? as n from `pg_class` limit ? ',
    );
  });

  test('unhandled rejections are exactly the raw client’s, per adapter', async () => {
    // In a process of its own: bun:test fails a test on an unhandled rejection.
    const probe = Bun.spawn(['bun', `${import.meta.dir}/fixtures/sql-unhandled-probe.ts`], {
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const out = await new Response(probe.stdout).text();

    await probe.exited;
    const report = JSON.parse(out.trim().split('\n').pop()!) as Record<
      string,
      Record<string, [number, number]>
    >;

    // SQLite reports a query nobody awaited in time; tracing must not add or hide any.
    expect(report.sqlite!.neverAwaited).toEqual([1, 1]);
    expect(report.sqlite!.awaitedInTryCatch).toEqual([0, 0]);

    for (const scenarios of Object.values(report))
      for (const [raw, traced] of Object.values(scenarios)) expect(traced).toBe(raw);
  });

  test('fragments made before a tracer was there are still written in place', async () => {
    const { clientSpans } = await spanApp([]);
    const instrumentation = Instrumentation.latest;
    let on = false;
    const sql = traceSql(new SQL(':memory:'), () => (on ? instrumentation : undefined));
    const where = sql`where ${'secret'} = ${'secret'}`;
    const table = sql('sqlite_master');
    const raw = sql.unsafe('select name from ');

    on = true;
    await trace.startActiveSpan('outer', () => sql`${raw}${table} ${where}`);
    await sql.close();
    const [s] = await clientSpans();

    expect(s!.name).toBe('SELECT sqlite_master');
    expect(s!.attributes['db.query.text']).toBe('select name from `sqlite_master` where ?  = ? ');
  });

  test('a failing query ends ERROR with the error type', async () => {
    const { app, clientSpans } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      await expect(sql`select * from missing_table`).rejects.toThrow();
    });
    const [s] = await clientSpans();

    expect(s!.name).toBe('SELECT missing_table');
    expect(s!.status.code).toBe(SpanStatusCode.ERROR);
    expect(s!.attributes['error.type']).toBeString();
  });

  test('queryText: raw keeps literals, false drops the text; requireParent: false traces roots', async () => {
    const raw = await spanApp([sqlite()], {
      instrument: { db: { queryText: 'raw', requireParent: false } },
    });

    await raw.app.get(Sql)`select 1 as one where 'a' = ${'b'}`;
    const [r] = await raw.clientSpans();

    expect(r!.parentSpanId).toBeUndefined();
    expect(r!.attributes['db.query.text']).toBe("select 1 as one where 'a' = ? ");

    const none = await spanApp([sqlite()], { instrument: { db: { queryText: false } } });

    await trace.startActiveSpan('outer', () => none.app.get(Sql)`select 2`);
    const [n] = await none.clientSpans();

    expect(n!.name).toBe('SELECT');
    expect(n!.attributes['db.query.text']).toBeUndefined();
  });

  test('instrument.db: false makes no spans and leaves queries untouched', async () => {
    const { app, clientSpans } = await spanApp([sqlite()], { instrument: { db: false } });
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      const q = sql`select 1`;

      expect(Object.hasOwn(q, 'then')).toBe(false);
      await q;
    });
    expect(await clientSpans()).toHaveLength(0);
  });

  test('without a tracer (a logger only, or nothing) a query is Bun’s, as is', async () => {
    for (const logger of [true, false]) {
      const app = await plainApp([sqlite()], { logger });
      const sql = app.get(Sql);

      expect(sql).toBeInstanceOf(SQL);
      const q = sql`select 1 as one`;

      expect(Object.hasOwn(q, 'then')).toBe(false);
      expect(await q).toEqual([{ one: 1 }] as never);
    }
  });

  test('traceSql() on a client of your own; a traced client is returned as is', async () => {
    const { clientSpans } = await spanApp([]);
    const own = new SQL(':memory:');
    const traced = traceSql(own);

    expect(traceSql(traced)).toBe(traced);
    expect(traced).toBeInstanceOf(SQL);
    await trace.startActiveSpan('outer', () => traced`select 3`);
    await own.close();
    expect((await clientSpans()).map((s) => s.name)).toEqual(['SELECT']);
  });
});
