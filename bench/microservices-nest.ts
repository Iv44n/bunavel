/**
 * @nestjs/microservices request-reply throughput and latency, the same measurement as
 * bench/microservices.ts (payload, warm-up, discarded first round, concurrency 1 and 64,
 * rounds), with Nest's own server and client on each transport, on Node and then on Bun.
 *
 *   bun bench/microservices-nest.ts     # BENCH_ROUNDS, BENCH_SECONDS, BENCH_ONLY, BENCH_* broker URLs
 *
 * TCP always runs; the brokers run when their URLs are set (`bun bench/brokers.ts up` prints
 * them). Results go to bench/results-microservices-nest.json (or RESULTS); when a runtime or a
 * transport fails they go to <file>.partial.json instead and the exit code is 1.
 */
import { $ } from 'bun';
import { resultsFile } from './http/guards';
import { median } from './http/harness';
import { waitIdle } from './http/idle';

const DIR = `${import.meta.dir}/servers/microservices`;

await $`bun build nest.ts --target=node --packages=external --outdir=dist`.cwd(DIR).quiet();

type Sample = Record<string, { rps: number; p50: number; p99: number }>;
const runtimes = { node: ['node', 'dist/nest.js'], bun: ['bun', 'nest.ts'] };
const rows: object[] = [];
const failed: Array<{ runtime: string; transport?: string; error: string }> = [];

for (const [runtime, cmd] of Object.entries(runtimes)) {
  await waitIdle(`nest @${runtime}`);
  const proc = Bun.spawn(cmd, { cwd: DIR, stdout: 'pipe', stderr: 'inherit', env: process.env });
  const out = await new Response(proc.stdout).text();
  const code = await proc.exited;

  if (code !== 0 || !out.trim()) {
    console.error(`nest @${runtime}: the bench process failed (exit ${code})`);
    failed.push({ runtime, error: `the bench process exited ${code}` });
    continue;
  }

  const result = JSON.parse(out.trim().split('\n').at(-1)!) as {
    payloadBytes: number;
    samples: Record<string, Sample[]>;
    failed: Array<{ transport: string; error: string }>;
  };

  for (const f of result.failed) {
    console.error(`nest @${runtime} ${f.transport}: FAILED: ${f.error}`);
    failed.push({ runtime, ...f });
  }

  console.log(`nest @${runtime}, payload ${result.payloadBytes} bytes`);

  for (const [transport, runs] of Object.entries(result.samples)) {
    for (const c of Object.keys(runs[0] ?? {})) {
      const cell = runs.map((r) => r[c]!);
      const rates = cell.map((r) => r.rps);
      const mid = median(rates);
      const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
      const sd = Math.sqrt(rates.reduce((a, b) => a + (b - mean) ** 2, 0) / rates.length);
      const p50 = median(cell.map((r) => r.p50));
      const p99 = median(cell.map((r) => r.p99));

      rows.push({
        runtime,
        transport,
        concurrency: Number(c),
        rps: mid,
        sd,
        runs: rates.map(Math.round),
        p50,
        p99,
      });
      console.log(
        `${transport.padEnd(6)} c=${c.padEnd(3)} ${mid.toFixed(0).padStart(7)} req/s ± ${((sd / mean) * 100).toFixed(1).padStart(4)}% (${Math.min(...rates).toFixed(0)}–${Math.max(...rates).toFixed(0)})   p50 ${p50.toFixed(2)} ms   p99 ${p99.toFixed(2)} ms`,
      );
    }
  }

  console.log('');
}

// A failed runtime or transport never overwrites the full results with fewer rows.
const target = process.env.RESULTS ?? `${import.meta.dir}/results-microservices-nest.json`;
const file = resultsFile(target, {
  // Without every broker URL only some transports run: that's a filtered run too.
  filtered:
    process.env.BENCH_ONLY !== undefined ||
    !['REDIS_URL', 'NATS_URL', 'RMQ_URL', 'KAFKA_BROKERS', 'MQTT_URL'].every(
      (n) => process.env[`BENCH_${n}`] ?? process.env[`TEST_${n}`],
    ),
  rows: rows.length,
  failed: failed.length,
});

await Bun.write(
  file,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      bun: Bun.version,
      node: (await $`node --version`.nothrow().text()).trim() || null,
      settings: {
        rounds: Number(process.env.BENCH_ROUNDS ?? 3),
        warmupRounds: 1,
        seconds: Number(process.env.BENCH_SECONDS ?? 3),
      },
      aggregation:
        'median req/s of the rounds after one discarded warm-up round (sd: their standard deviation), median p50/p99',
      rows,
      failed,
    },
    null,
    2,
  ),
);

if (failed.length > 0) {
  console.error(`${failed.length} failure(s); results in ${file}`);
  process.exitCode = 1;
}
