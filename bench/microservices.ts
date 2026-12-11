/**
 * Microservices request–reply throughput and latency: the native wire against the 'nest' wire
 * per transport, and Redis pub/sub against Redis streams, at concurrency 1 and 64. Server and
 * client run in this process; the variants of a transport alternate, round after round, so a
 * drift of the machine or the broker hits each alike. A first round of every variant is run and
 * discarded (a broker's first connections, topic and group setup, are slower); rates are the
 * median of the rounds after it, with their standard deviation and range; latencies the median.
 *
 *   bun bench/microservices.ts
 *
 * TCP always runs; the brokers run when their URLs are set: BENCH_REDIS_URL, BENCH_NATS_URL,
 * BENCH_RMQ_URL, BENCH_KAFKA_BROKERS, BENCH_MQTT_URL (the TEST_* variables work too).
 * BENCH_ROUNDS (default 3) and BENCH_SECONDS (per measurement, default 3) set the length;
 * BENCH_ONLY (`TCP,NATS`...) runs only those transports; BENCH_PAD adds that many bytes to the
 * payload; RESULTS sets the results file (default bench/results-microservices.json). A transport
 * that fails is left out, the results go to <file>.partial.json instead, and the exit code is 1.
 *
 * Brokers in Docker Desktop are reached through its port forwarder, which on macOS loses up to
 * half the rate at some message sizes (and nothing a few bytes away), whatever the
 * wire. For numbers that compare wires, run the bench in a container on the brokers' network:
 *
 *   docker run --rm --network <net> -v "$PWD":/app -w /app -e BENCH_MQTT_URL=mqtt://<broker>:1883 \
 *     oven/bun bun bench/microservices.ts
 */
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  type ClientOptions,
  type ClientProxy,
  type MicroserviceOptions,
} from 'bunavel/microservices';
// Every transport it may bench.
import 'bunavel/microservices/all';
import { resultsFile } from './http/guards';
import { median } from './http/harness';

const env = (name: string) => process.env[`BENCH_${name}`] ?? process.env[`TEST_${name}`];
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3);
const SECONDS = Number(process.env.BENCH_SECONDS ?? 3);
const CONCURRENCY = [1, 64];
const run = crypto.randomUUID().slice(0, 8);
const PATTERN = `bench.${run}.echo`;
const PAD = Number(process.env.BENCH_PAD ?? 0);
const PAYLOAD = {
  id: 42,
  name: 'Ada Lovelace',
  tags: ['math', 'engines'],
  active: true,
  ...(PAD > 0 ? { pad: 'x'.repeat(PAD) } : {}),
};

@Controller()
class Echo {
  @MessagePattern(PATTERN)
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Echo] })
class EchoModule {}

interface Variant {
  name: string;
  server: Partial<MicroserviceOptions>;
  client: Partial<ClientOptions>;
}

interface Bench {
  transport: string;
  /** The transport options of the server and its clients. */
  options: Record<string, unknown>;
  variants: Variant[];
}

const wires = (extra: Record<string, unknown> = {}): Variant[] =>
  (['native', 'nest'] as const).map((wire) => ({
    name: wire,
    server: { wire, ...extra },
    client: { wire, ...extra },
  }));

function benches(): Bench[] {
  const out: Bench[] = [
    { transport: 'TCP', options: { host: '127.0.0.1', port: 0 }, variants: wires() },
  ];
  const redis = env('REDIS_URL');
  const nats = env('NATS_URL');
  const rmq = env('RMQ_URL');
  const kafka = env('KAFKA_BROKERS');
  const mqtt = env('MQTT_URL');

  if (redis) {
    out.push({ transport: 'REDIS', options: { url: redis }, variants: wires() });
    const streams = { url: redis, streams: { prefix: `bench:${run}` } };

    out.push({
      transport: 'REDIS',
      options: { url: redis },
      variants: [
        { name: 'pub/sub', server: { wire: 'native' }, client: { wire: 'native' } },
        {
          name: 'streams',
          server: { wire: 'native', options: streams },
          client: { wire: 'native', options: streams },
        },
      ],
    });
  }

  if (nats) out.push({ transport: 'NATS', options: { servers: nats }, variants: wires() });

  if (rmq)
    out.push({
      transport: 'RMQ',
      options: { urls: [rmq], queue: `bench-${run}`, queueOptions: { autoDelete: true } },
      variants: wires(),
    });

  if (mqtt) out.push({ transport: 'MQTT', options: { url: mqtt }, variants: wires() });

  if (kafka)
    out.push({
      transport: 'KAFKA',
      options: {
        client: { brokers: kafka.split(','), clientId: `bench-${run}` },
        subscribe: { fromBeginning: false },
        subscribeToResponseOf: [PATTERN],
      },
      variants: wires(),
    });

  return out;
}

/** Requests per second and latency percentiles of `client`, `concurrency` loops for SECONDS. */
async function measure(client: ClientProxy, concurrency: number) {
  const latencies: number[] = [];
  const end = performance.now() + SECONDS * 1000;

  const loop = async () => {
    while (performance.now() < end) {
      const started = performance.now();

      await client.send(PATTERN, PAYLOAD);
      latencies.push(performance.now() - started);
    }
  };

  const began = performance.now();

  await Promise.all(Array.from({ length: concurrency }, loop));
  const elapsed = (performance.now() - began) / 1000;

  latencies.sort((a, b) => a - b);
  const at = (q: number) =>
    latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))]!;

  return { rps: latencies.length / elapsed, p50: at(0.5), p99: at(0.99) };
}

/** Starts a server and a client of one variant, warms them up, measures each concurrency. */
async function once(bench: Bench, variant: Variant) {
  const { options: serverOptions, ...server } = variant.server as { options?: object };
  const { options: clientOptions, ...client } = variant.client as { options?: object };
  const app = await Bunavel.createMicroservice(EchoModule, {
    transport: bench.transport,
    options: { ...bench.options, ...serverOptions },
    ...server,
  } as MicroserviceOptions);

  app.logger = { error: () => {}, warn: () => {} };
  await app.listen();
  const port = (app as { port?: number }).port;
  const proxy = createClient({
    transport: bench.transport,
    options: { ...bench.options, ...(port ? { port } : {}), ...clientOptions },
    timeout: 30_000,
    ...client,
  } as ClientOptions);

  try {
    for (let i = 0; i < 200; i++) await proxy.send(PATTERN, PAYLOAD);

    const results: Record<number, Awaited<ReturnType<typeof measure>>> = {};

    for (const c of CONCURRENCY) results[c] = await measure(proxy, c);

    return results;
  } finally {
    await proxy.close();
    await app.close();
  }
}

console.log(
  `rounds ${ROUNDS}, ${SECONDS}s per measurement, payload ${JSON.stringify(PAYLOAD).length} bytes\n`,
);
const only = process.env.BENCH_ONLY?.split(',');
const rows: object[] = [];
const failed: Array<{ transport: string; variant: string; error: string }> = [];

for (const bench of benches().filter((b) => !only || only.includes(b.transport))) {
  const samples = new Map<string, Array<Awaited<ReturnType<typeof once>>>>();
  let current = bench.variants[0]!.name; // the variant in progress, for a failure's message

  try {
    // Round 0 is the warm-up, discarded.
    for (let round = 0; round <= ROUNDS; round++) {
      // Alternate which variant goes first.
      const order = round % 2 === 0 ? bench.variants : [...bench.variants].reverse();

      for (const variant of order) {
        current = variant.name;
        const result = await once(bench, variant);

        if (round > 0) samples.set(variant.name, [...(samples.get(variant.name) ?? []), result]);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    console.error(`${bench.transport} ${current}: FAILED: ${message}\n`);
    failed.push({ transport: bench.transport, variant: current, error: message });
    continue;
  }

  for (const c of CONCURRENCY) {
    for (const variant of bench.variants) {
      const runs = samples.get(variant.name)!.map((r) => r[c]!);
      const rates = runs.map((r) => r.rps);
      const mid = median(rates);
      const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
      const sd = Math.sqrt(rates.reduce((a, b) => a + (b - mean) ** 2, 0) / rates.length);
      const p50 = median(runs.map((r) => r.p50));
      const p99 = median(runs.map((r) => r.p99));

      rows.push({
        transport: bench.transport,
        variant: variant.name,
        concurrency: c,
        rps: mid,
        sd,
        runs: rates.map(Math.round),
        p50,
        p99,
      });
      console.log(
        `${bench.transport.padEnd(6)} ${variant.name.padEnd(8)} c=${String(c).padEnd(3)} ${mid.toFixed(0).padStart(7)} req/s ± ${((sd / mean) * 100).toFixed(1).padStart(4)}% (${Math.min(...rates).toFixed(0)}–${Math.max(...rates).toFixed(0)})   p50 ${p50.toFixed(2)} ms   p99 ${p99.toFixed(2)} ms`,
      );
    }
  }

  console.log('');
}

// A failed transport never overwrites the full results with fewer rows.
const target = process.env.RESULTS ?? `${import.meta.dir}/results-microservices.json`;
const file = resultsFile(target, {
  // Without every broker URL only some transports run: that's a filtered run too.
  filtered:
    only !== undefined ||
    !['REDIS_URL', 'NATS_URL', 'RMQ_URL', 'KAFKA_BROKERS', 'MQTT_URL'].every((n) => env(n)),
  rows: rows.length,
  failed: failed.length,
});

await Bun.write(
  file,
  JSON.stringify(
    {
      date: new Date().toISOString(),
      bun: Bun.version,
      settings: {
        rounds: ROUNDS,
        warmupRounds: 1,
        seconds: SECONDS,
        payloadBytes: JSON.stringify(PAYLOAD).length,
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

if (failed.length > 0) console.error(`${failed.length} transport(s) failed; results in ${file}`);

process.exit(failed.length > 0 ? 1 : 0);
