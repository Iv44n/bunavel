/**
 * Durable workflow throughput: short workflows (3 steps, no waits) started up front, then run
 * by one worker process at a given concurrency. Each step is one journal write; each execution
 * also claims, loads its journal and saves its outcome. Reports workflows/s and steps/s.
 *
 *   bun bench/workflows.ts
 *
 * SQLite (a temp file) and the in-memory store always run; Postgres and MySQL when their URLs are
 * set: BENCH_PG_URL, BENCH_MYSQL_URL (the TEST_* variables work too). BENCH_N (instances, default
 * 2000), BENCH_CONCURRENCY (default 32; SQLite runs at 1, its writes are serialized anyway).
 */
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { Bunavel, Module } from 'bunavel';
import {
  Workflow,
  WorkflowClient,
  WorkflowsModule,
  type WorkflowContext,
  type WorkflowRunner,
  type WorkflowsModuleOptions,
} from 'bunavel/workflows';

const N = Number(process.env.BENCH_N ?? 2000);
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY ?? 32);
const STEPS = 3;
const file = join(tmpdir(), `bunavel-wf-bench-${process.pid}.sqlite`);

@Workflow('bench')
class Bench implements WorkflowRunner<number, number> {
  async run(ctx: WorkflowContext, n: number) {
    const a = await ctx.step('a', () => n + 1);
    const b = await ctx.step('b', () => a * 2);

    return ctx.step('c', () => b - 1);
  }
}

async function measure(label: string, store: WorkflowsModuleOptions['store'], concurrency: number) {
  let completed = 0;
  let done!: () => void;
  const finished = new Promise<void>((resolve) => (done = resolve));

  @Module({
    imports: [
      WorkflowsModule.forRoot({
        store,
        worker: { concurrency, autoStart: false, pollInterval: 50 },
        logger: { debug() {}, warn() {}, error: (m, e) => console.error(m, e) },
        onEvent: (e) => {
          if (e.type === 'workflow.completed' && ++completed === N) done();
        },
      }),
    ],
    providers: [Bench],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  await app.init();
  const client = app.get(WorkflowClient);
  const s0 = performance.now();

  for (let i = 0; i < N; i += 100)
    await Promise.all(
      Array.from({ length: Math.min(100, N - i) }, (_, k) => client.start(Bench, i + k)),
    );

  const startMs = performance.now() - s0;
  const t0 = performance.now();
  const { WorkflowWorker } = await import('bunavel/workflows');

  await app.get(WorkflowWorker).start();
  await finished;
  const ms = performance.now() - t0;

  await app.close();
  const wfs = (N / ms) * 1000;

  console.log(
    `${label.padEnd(10)} c=${String(concurrency).padEnd(3)} starts ${((N / startMs) * 1000).toFixed(0).padStart(6)}/s   ` +
      `workflows ${wfs.toFixed(0).padStart(6)}/s   steps ${(wfs * STEPS).toFixed(0).padStart(6)}/s`,
  );
}

const pg = process.env.BENCH_PG_URL ?? process.env.TEST_PG_URL;
const mysql = process.env.BENCH_MYSQL_URL ?? process.env.TEST_MYSQL_URL;
const prefix = `wfbench_${process.pid}_`;

const drop = async (url: string) => {
  const admin = new SQL(url);

  for (const t of [
    'instances',
    'journal',
    'signals',
    'waits',
    'schedules',
    'rate_limits',
    'locks',
    'migrations',
  ])
    await admin.unsafe(`drop table if exists ${prefix}${t}`);

  await admin.close();
};

console.log(`${N} workflows of ${STEPS} steps each, Bun ${Bun.version}`);

for (const c of [1, 8]) await measure('memory', 'memory', c);

await measure('sqlite', { sql: new SQL(`sqlite://${file}`), tablePrefix: prefix }, 1);
rmSync(file, { force: true });
// WAL with synchronous=NORMAL: commits don't fsync the main file (the usual setting for apps).
const wal = new SQL(`sqlite://${file}`);

await wal`pragma journal_mode = wal`;
await wal`pragma synchronous = normal`;

for (const c of [1, 8]) await measure('sqlite wal', { sql: wal, tablePrefix: `${prefix}${c}_` }, c);

await wal.close();

for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });

for (const [label, url] of [
  ['postgres', pg],
  ['mysql', mysql],
] as const) {
  if (!url) continue;

  await drop(url);
  await measure(
    label,
    { sql: new SQL({ url, max: CONCURRENCY + 4 }), tablePrefix: prefix },
    CONCURRENCY,
  );
  await drop(url);
}
