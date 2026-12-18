// Run as its own process by telemetry-db-sql.test.ts (bun:test fails a test on an unhandled
// rejection before listeners see it). For each adapter it can reach (SQLite always, Postgres
// with TEST_PG_URL, MySQL with TEST_MYSQL_URL), counts the unhandled rejections each way of
// running a failing query leaves, on a raw client and on a traced one, and prints
// `{ adapter: { scenario: [raw, traced] } }`: tracing must not change them.
import { SQL } from 'bun';
import { Bunavel, Module } from 'bunavel';
import { traceSql } from 'bunavel/sql';
import { InMemorySpanExporter, TelemetryModule, trace } from 'bunavel/telemetry';

let unhandled = 0;

process.on('unhandledRejection', () => unhandled++);

const MISSING = 'select * from no_such_table_probe';

const scenarios: Record<string, (sql: SQL) => Promise<unknown>> = {
  neverAwaited: async (sql) => void sql.unsafe(MISSING).execute(),
  awaitedInTryCatch: async (sql) => {
    try {
      await sql.unsafe(MISSING).execute();
    } catch {}
  },
  caughtLate: async (sql) => {
    const q = sql.unsafe(MISSING).execute();

    await Bun.sleep(50);
    await q.catch(() => {});
  },
  awaitedTagged: async (sql) => {
    await sql`select * from no_such_table_probe`.catch(() => {});
  },
  fireAndForgetInTransaction: async (sql) => {
    await sql
      .begin(async (tx) => {
        void tx.unsafe(MISSING).execute();
        await Bun.sleep(20);
      })
      .catch(() => {});
  },
};

async function count(run: () => Promise<unknown>): Promise<number> {
  const before = unhandled;

  await trace.startActiveSpan('outer', run);
  await Bun.sleep(60);

  return unhandled - before;
}

@Module({
  imports: [
    TelemetryModule.forRoot({ tracing: { exporter: new InMemorySpanExporter() }, metrics: false }),
  ],
})
class ProbeModule {}
const app = await Bunavel.create(ProbeModule);

await app.init();
const adapters: Record<string, string | undefined> = {
  sqlite: ':memory:',
  postgres: process.env.TEST_PG_URL,
  mysql: process.env.TEST_MYSQL_URL,
};
const report: Record<string, Record<string, [number, number]>> = {};

for (const [adapter, url] of Object.entries(adapters)) {
  if (!url) continue;

  const raw = new SQL(url);
  const traced = traceSql(new SQL(url));

  report[adapter] = {};

  for (const [name, run] of Object.entries(scenarios))
    report[adapter][name] = [await count(() => run(raw)), await count(() => run(traced))];

  await raw.close();
  await traced.close();
}

console.log(JSON.stringify(report));
await app.close();
