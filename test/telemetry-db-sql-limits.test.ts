// bunavel/sql spans on SQLite, for every way a query starts (SQLite settles it inside the
// method that starts it), and db.query.text's bounds; option and attribute edge cases.
import { afterEach, describe, expect, test } from 'bun:test';
import { Sql, SqlModule } from 'bunavel/sql';
import { TelemetryModule, trace } from 'bunavel/telemetry';
import { spanTargetOf } from '../packages/sql/src/utils/span-target';
import { capText, collapseValues } from '../packages/telemetry/src/utils/sql-text-limits';
import { typeormSpanTarget } from '../packages/typeorm/src/utils/span-target';
import { closeApps, spanApp } from './fixtures/db-spans';

afterEach(closeApps);

const sqlite = () => SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' });

describe('every way a SQLite query starts ends its span', () => {
  test('then, catch, finally, execute, run, values, raw', async () => {
    const { app, clientSpans } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      await sql`select 1 as via_then`;
      await sql`select * from missing_catch`.catch(() => {});
      await sql`select 1 as via_finally`.finally(() => {});
      await sql`select 1 as via_execute`.execute();
      await (sql`select 1 as via_run` as unknown as { run(): Promise<unknown> }).run();
      await sql`select 1 as via_values`.values();
      await sql`select 1 as via_raw`.raw();
      await sql.unsafe('select * from missing_unsafe').catch(() => {});
    });
    const spans = await clientSpans();
    const texts = spans.map((s) => s.attributes['db.query.text']);

    expect(texts).toEqual([
      'select ? as via_then',
      'select * from missing_catch',
      'select ? as via_finally',
      'select ? as via_execute',
      'select ? as via_run',
      'select ? as via_values',
      'select ? as via_raw',
      'select * from missing_unsafe',
    ]);
    // Each ended once: exported spans are ended ones.
    expect(new Set(spans.map((s) => s.spanId)).size).toBe(8);
  });
});

describe('db.query.text bounds', () => {
  test('a bulk insert records its first row and a count; long text is cut at a boundary', async () => {
    const { app, clientSpans } = await spanApp([sqlite()], {
      instrument: { db: { maxQueryTextLength: 120 } },
    });
    const sql = app.get(Sql);
    const rows = Array.from({ length: 500 }, (_, i) => ({ id: i, email: `user${i}@example.com` }));

    await sql`create table bulk (id integer, email text)`;
    await trace.startActiveSpan('outer', async () => {
      await sql`insert into bulk ${sql(rows)}`;
      await sql
        .unsafe(`select ${Array.from({ length: 200 }, (_, i) => `c${i}`).join(', ')} from bulk`)
        .catch(() => {});
    });
    const [insert, wide] = await clientSpans();

    expect(insert!.name).toBe('INSERT bulk');
    expect(insert!.attributes['db.query.text']).toBe(
      'insert into bulk (`id`, `email`) VALUES(?, ?), …499 more rows ',
    );
    // The summary reads the whole statement, not the cut text.
    expect(wide!.name).toBe('SELECT bulk');
    const text = wide!.attributes['db.query.text'] as string;

    expect(text.length).toBeLessThanOrEqual(120);
    expect(text.endsWith('…')).toBe(true);
    expect(text).toMatch(/^select c0, c1, /);
  });

  test('text shortened before sanitizing is marked cut even when it then fits', async () => {
    const { app, clientSpans } = await spanApp([sqlite()], {
      instrument: { db: { maxQueryTextLength: 40 } },
    });
    // 4 × 40 characters are sanitized; the long literal there becomes one `?`.
    const literal = 'x'.repeat(400);

    await trace.startActiveSpan('outer', () =>
      app
        .get(Sql)
        .unsafe(`select '${literal}' as a, 1 as b`)
        .catch(() => {}),
    );
    const [s] = await clientSpans();

    expect(s!.attributes['db.query.text']).toBe('select ?…');
  });

  test('a later method that throws leaves the running query’s span alone', async () => {
    const { app, clientSpans } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      const q = sql`select 1 as kept`;

      q.execute();
      // SQLite has no COPY: readable() throws.
      expect(() => (q as unknown as { readable(): unknown }).readable()).toThrow();
      await q;
    });
    const [s] = await clientSpans();

    expect(s!.status.code).toBe(0);
    expect(s!.attributes['error.type']).toBeUndefined();
  });

  test('connect() resolves with the traced client', async () => {
    const { app } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    expect(await sql.connect()).toBe(sql);
  });

  test('collapseValues() and capText()', () => {
    expect(collapseValues('insert into t values ($1, $2), ($3, $4)')).toBe(
      'insert into t values ($1, $2), ($3, $4)',
    );
    expect(
      collapseValues("insert into t values ('a', 1), ('b', 2), ('c', (3)) on conflict do nothing"),
    ).toBe("insert into t values ('a', 1), …2 more rows on conflict do nothing");
    expect(capText('abc def ghi', 8)).toBe('abc def…');
    expect(capText('short', 8)).toBe('short');
    // Never past max, the mark included.
    expect(capText('12345678', 8, true)).toBe('1234567…');
    expect(capText('1234567', 8, true)).toBe('1234567…');
    expect(capText('x'.repeat(100), 8).length).toBe(8);
  });
});

describe('option and attribute edge cases', () => {
  test('instrument.db and instrument.redis options are validated with their path', () => {
    const bad = (instrument: unknown) => () =>
      TelemetryModule.forRoot({ tracing: { instrument: instrument as never } });

    expect(bad({ db: null })).toThrow('tracing.instrument.db must be a boolean or an object');
    expect(bad({ redis: 'yes' })).toThrow('tracing.instrument.redis must be a boolean');
    expect(bad({ db: { requireParent: 'no' } })).toThrow(
      'tracing.instrument.db.requireParent must be a boolean',
    );
    expect(bad({ redis: { errorMessages: 1 } })).toThrow(
      'tracing.instrument.redis.errorMessages must be a boolean',
    );
    expect(bad({ db: { maxQueryTextLength: 0 } })).toThrow(
      'tracing.instrument.db.maxQueryTextLength must be a positive integer',
    );
  });

  test('server.address without IPv6 brackets; TypeORM reads url first, decoded', () => {
    const fake = { options: { adapter: 'postgres', hostname: '[::1]', port: 5432, database: 'd' } };

    expect(spanTargetOf(fake as never).attributes['server.address']).toBe('::1');
    expect(
      typeormSpanTarget({
        type: 'postgres',
        url: 'postgres://u:p@db.internal:6543/my%20db',
        host: 'ignored',
        port: 1,
        database: 'ignored',
      } as never).attributes,
    ).toMatchObject({
      'server.address': 'db.internal',
      'server.port': 6543,
      'db.namespace': 'my db',
    });
  });
});
