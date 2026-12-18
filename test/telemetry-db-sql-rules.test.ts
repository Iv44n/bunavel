// Database spans under the tracer's own rules, on SQLite in memory: skip rules see a query's
// name and db.query.* attributes, runs of one query collapse, and a driver's error message
// (it quotes values) reaches no span: not the query's, nor the spans the error propagates to.
import { afterEach, describe, expect, test } from 'bun:test';
import { Sql, SqlModule } from 'bunavel/sql';
import { SpanStatusCode, Telemetry, trace, type SpanData } from 'bunavel/telemetry';
import { closeApps, spanApp } from './fixtures/db-spans';

afterEach(closeApps);

const sqlite = () => SqlModule.forRoot({ adapter: 'sqlite', filename: ':memory:' });

/** SQLite's error for a bad JSON path quotes it: `bad JSON path: 'jane@example.com'`. */
const SECRET = 'jane@example.com';

async function seeded(sql: Sql): Promise<void> {
  await sql`create table users (id integer primary key, email text not null)`;
}

/** Runs a pool's `SELECT 1` and a real query inside a traced call; the client spans' names. */
async function pingAndQuery(skip: NonNullable<Parameters<typeof spanApp>[1]>['tracing']) {
  const { app, clientSpans } = await spanApp([sqlite()], { tracing: skip });
  const sql = app.get(Sql);

  await seeded(sql);
  await trace.startActiveSpan('outer', async () => {
    await sql`SELECT 1`;
    await sql`select id from users where id = ${1}`;
  });

  return (await clientSpans()).map((s) => s.name);
}

describe('skip rules on database spans', () => {
  test('a rule sees the span name read from the statement', async () => {
    expect(await pingAndQuery({ skip: [{ name: 'SELECT' }] })).toEqual(['SELECT users']);
  });

  test('a rule sees db.query.text, sanitized', async () => {
    expect(await pingAndQuery({ skip: [{ attributes: { 'db.query.text': 'SELECT ?' } }] })).toEqual(
      ['SELECT users'],
    );
    expect(
      await pingAndQuery({ skip: [(span) => span.attributes['db.query.summary'] === 'SELECT'] }),
    ).toEqual(['SELECT users']);
  });

  test('the database system is not the name: a rule on it skips nothing', async () => {
    expect(await pingAndQuery({ skip: [{ name: 'sqlite' }] })).toEqual(['SELECT', 'SELECT users']);
  });
});

describe('collapsing database spans', () => {
  test('20 identical queries keep 5 and one summary; failed ones are exported whole', async () => {
    const { app, clientSpans } = await spanApp([sqlite()], { tracing: { collapse: true } });
    const sql = app.get(Sql);

    await trace.startActiveSpan('outer', async () => {
      for (let i = 0; i < 20; i++) {
        const path = i === 7 || i === 15 ? SECRET : '$.a';

        await sql`select json_extract('{"a":1}', ${path})`.catch(() => {});
      }
    });
    const spans = await clientSpans();
    const summaries = spans.filter((s) => s.attributes['bunavel.collapsed.count'] !== undefined);
    const failed = spans.filter((s) => s.status.code === SpanStatusCode.ERROR);

    expect(spans).toHaveLength(5 + 2 + 1);
    expect(failed).toHaveLength(2);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.attributes).toMatchObject({
      'db.query.text': 'select json_extract(?, ? )',
      'bunavel.collapsed.count': 13,
      'bunavel.collapsed.run.count': 20,
      'bunavel.collapsed.run.errors': 2,
    });
    expect(JSON.stringify(spans)).not.toContain(SECRET);
  });
});

/** Every exported span, with what a driver's message would leave in it. */
const dump = (spans: readonly SpanData[]) => JSON.stringify(spans);

describe("a driver's error message reaches no span", () => {
  test('nor the span of the call the error propagates to', async () => {
    const { app, exporter } = await spanApp([sqlite()]);
    const sql = app.get(Sql);
    let error: unknown;

    await trace
      .startActiveSpan('outer', async () => {
        await sql`select json_extract('{}', ${SECRET})`;
      })
      .catch((e: unknown) => (error = e));
    await app.get(Telemetry).forceFlush();

    // The error the app gets is the driver's, message and all.
    expect((error as Error).message).toContain(SECRET);
    const outer = exporter.find('outer')!;
    const event = outer.events.find((e) => e.name === 'exception')!;

    expect(outer.status.code).toBe(SpanStatusCode.ERROR);
    expect(outer.attributes['error.type']).toBe('SQLiteError');
    expect(event.attributes!['exception.type']).toBe('SQLiteError');
    expect(event.attributes!['exception.message']).toBeUndefined();
    expect(String(event.attributes!['exception.stacktrace'])).toStartWith('SQLiteError\n');
    expect(exporter.spans).toHaveLength(2);
    expect(dump(exporter.spans)).not.toContain(SECRET);
  });

  test('nor one wrapping it, as its cause or as TypeORM’s driverError', async () => {
    const { app, exporter } = await spanApp([sqlite()]);
    const sql = app.get(Sql);

    for (const wrap of [
      (e: unknown) => new Error(`query failed: ${(e as Error).message}`, { cause: e }),
      (e: unknown) =>
        Object.assign(new Error(`QueryFailedError: ${(e as Error).message}`), { driverError: e }),
    ])
      await trace
        .startActiveSpan('outer', async () => {
          await sql`select json_extract('{}', ${SECRET})`.catch((e: unknown) => {
            throw wrap(e);
          });
        })
        .catch(() => {});

    await app.get(Telemetry).forceFlush();

    expect(exporter.spans.filter((s) => s.name === 'outer')).toHaveLength(2);
    expect(dump(exporter.spans)).not.toContain(SECRET);
  });

  test('nor an unhandled-error span', async () => {
    const { app, exporter } = await spanApp([sqlite()], {
      tracing: { errors: { unhandled: { rejections: true } } },
    });
    const sql = app.get(Sql);
    let error: unknown;

    await trace.startActiveSpan('outer', async () => {
      error = await sql`select json_extract('{}', ${SECRET})`.catch((e: unknown) => e);
    });

    const keep = (): void => {};

    process.on('unhandledRejection', keep);

    try {
      process.emit('unhandledRejection', error, Promise.resolve());
    } finally {
      process.off('unhandledRejection', keep);
    }

    await app.get(Telemetry).forceFlush();
    const unhandled = exporter.spans.find((s) => s.name === 'unhandledRejection')!;

    expect(unhandled.status.code).toBe(SpanStatusCode.ERROR);
    expect(unhandled.events[0]!.attributes!['exception.type']).toBe('SQLiteError');
    expect(dump(exporter.spans)).not.toContain(SECRET);
  });

  test("with queryText: 'raw' the message is recorded, as on any span", async () => {
    const { app, exporter } = await spanApp([sqlite()], {
      instrument: { db: { queryText: 'raw' } },
    });
    const sql = app.get(Sql);

    await trace
      .startActiveSpan('outer', async () => {
        await sql`select json_extract('{}', ${SECRET})`;
      })
      .catch(() => {});
    await app.get(Telemetry).forceFlush();

    expect(exporter.find('outer')!.status.message).toContain(SECRET);
  });
});
