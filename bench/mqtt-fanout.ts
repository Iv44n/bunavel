/**
 * Many MQTT clients against one server (bench/mqtt-clients.ts with BENCH_CLIENTS): N client
 * instances (BENCH_CLIENTS, default `1,10,50`) call one pattern at once, at a total
 * concurrency of 64 and of N×4, per wire, protocol version and MQTT client. Besides req/s
 * and the p50 and p99 latency, it counts the reply messages the clients receive per request:
 * 1 on the native wire (each client has a reply topic of its own), N on the 'nest' wire
 * (every client of a pattern subscribes to its one `<pattern>/reply`, so each reply reaches
 * all of them). Variants alternate round after round (the order reversed every other round);
 * each figure is the median of the rounds, with their spread (min–max) for req/s.
 */
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  type ClientProxy,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { MqttClientTransport } from 'bunavel/microservices/mqtt';

const URL_ = process.env.BENCH_MQTT_URL ?? process.env.TEST_MQTT_URL;

if (!URL_) throw new Error('BENCH_MQTT_URL is required');

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3);
const SECONDS = Number(process.env.BENCH_SECONDS ?? 2);
const PAD = Number(process.env.BENCH_PAD ?? 100);
const NS = (process.env.BENCH_CLIENTS ?? '1,10,50').split(',').map(Number);
const KINDS = ['bunavel', 'mqtt.js'] as const;
const PATTERN = `bench/${crypto.randomUUID().slice(0, 8)}/fan`;
const payload = {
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
  client: (typeof KINDS)[number];
  wire: 'native' | 'nest';
  protocolVersion: 4 | 5;
}
interface Sample {
  rps: number;
  p50: number;
  p99: number;
  /** Reply messages the clients received, per request. */
  rx: number;
}

const variants: Variant[] = [];

for (const wire of ['native', 'nest'] as const)
  for (const protocolVersion of [4, 5] as const)
    for (const client of KINDS) variants.push({ client, wire, protocolVersion });

const key = (v: Variant) => `${v.wire} ${v.protocolVersion === 5 ? '5    ' : '3.1.1'} ${v.client}`;

/** `total` loops over `proxies` (loop i on client i mod N) for SECONDS. */
async function measure(proxies: ClientProxy[], total: number, received: () => number) {
  const latencies: number[] = [];
  const end = performance.now() + SECONDS * 1000;
  const before = received();

  const loop = async (i: number) => {
    const proxy = proxies[i % proxies.length]!;

    while (performance.now() < end) {
      const started = performance.now();

      await proxy.send(PATTERN, payload);
      latencies.push(performance.now() - started);
    }
  };

  const began = performance.now();

  await Promise.all(Array.from({ length: total }, (_, i) => loop(i)));
  const elapsed = (performance.now() - began) / 1000;

  // Replies to the last requests may still be on their way to the other clients.
  await Bun.sleep(50);
  latencies.sort((a, b) => a - b);
  const at = (q: number) =>
    latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * q))]!;
  const rx = (received() - before) / latencies.length;

  return { rps: latencies.length / elapsed, p50: at(0.5), p99: at(0.99), rx };
}

async function once(v: Variant, n: number): Promise<Record<number, Sample>> {
  const options = { url: URL_, client: v.client, protocolVersion: v.protocolVersion };
  const app = await Bunavel.createMicroservice(EchoModule, {
    transport: 'MQTT',
    wire: v.wire,
    options,
  } as MicroserviceOptions);

  app.logger = { error: () => {}, warn: () => {} };
  await app.listen();
  let received = 0;
  const transports = Array.from(
    { length: n },
    () => new MqttClientTransport(options, { wire: v.wire }),
  );
  const proxies = transports.map((t) =>
    createClient({ customClass: () => t, timeout: 30_000 } as Parameters<typeof createClient>[0]),
  );

  try {
    await Promise.all(transports.map((t) => t.connect()));

    for (const t of transports) t.unwrap().on('message', () => received++);

    await Promise.all(
      proxies.map(async (p) => {
        for (let i = 0; i < 50; i++) await p.send(PATTERN, payload);
      }),
    );
    const out: Record<number, Sample> = {};

    for (const total of new Set([64, n * 4]))
      out[total] = await measure(proxies, total, () => received);

    return out;
  } finally {
    await Promise.all(proxies.map((p) => p.close()));
    await app.close();
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

export async function runFanout(): Promise<void> {
  const results: Array<Record<string, unknown>> = [];

  console.log(
    `MQTT clients, many against one server: ${URL_}, ${ROUNDS} rounds, ${SECONDS}s per measurement, payload ${JSON.stringify(payload).length} bytes, Bun ${Bun.version}\n`,
  );
  console.log(
    'N   conc  wire   proto  client    req/s (min–max)             p50 ms  p99 ms  replies rx/req',
  );

  for (const n of NS) {
    const samples = new Map<string, Array<Record<number, Sample>>>();

    for (let round = 0; round < ROUNDS; round++) {
      const order = round % 2 === 0 ? variants : [...variants].reverse();

      for (const v of order)
        samples.set(key(v), [...(samples.get(key(v)) ?? []), await once(v, n)]);
    }

    for (const total of new Set([64, n * 4]))
      for (const v of variants) {
        const runs = samples.get(key(v))!.map((r) => r[total]!);
        const rps = runs.map((r) => r.rps);
        const row = {
          n,
          total,
          ...v,
          rps: median(rps),
          min: Math.min(...rps),
          max: Math.max(...rps),
          p50: median(runs.map((r) => r.p50)),
          p99: median(runs.map((r) => r.p99)),
          rx: median(runs.map((r) => r.rx)),
        };

        results.push(row);
        const range = `${row.rps.toFixed(0).padStart(6)} (${row.min.toFixed(0)}–${row.max.toFixed(0)})`;

        console.log(
          `${String(n).padEnd(3)} ${String(total).padEnd(5)} ${key(v).padEnd(23)} ${range.padEnd(27)} ${row.p50.toFixed(2).padStart(6)} ${row.p99.toFixed(2).padStart(7)}  ${row.rx.toFixed(2).padStart(6)}`,
        );
      }

    console.log('');
  }

  if (process.env.BENCH_JSON)
    await Bun.write(process.env.BENCH_JSON, JSON.stringify(results, null, 2));
}
