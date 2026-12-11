/**
 * The MQTT transport on bunavel's own MQTT client against `mqtt` (mqtt.js): request–reply
 * throughput and latency per wire ('native', 'nest') and protocol version (3.1.1, 5), at
 * concurrency 1 and 64. Server and client run in this process, both on the client measured.
 *
 * Both clients are measured side by side: for each wire and version, a round connects the two
 * (each its own server, client and topic) and alternates between them in short slices (ABBA),
 * so the two share each moment of the machine and the broker. The machine's speed can swing
 * between runs: in Docker Desktop on Apple Silicon a run may go 2–3× slower on every hop, the
 * broker's and the client's alike, and stay so for seconds. Measured one after the other, the
 * two clients drew different swings and a median of rounds compared luck, not clients. The
 * wires and versions alternate round after round (the order reversed every other round); each
 * figure is the median of the rounds, with their spread (min–max), and the ratio is the median
 * of the rounds' own ratios.
 *
 *   BENCH_MQTT_URL=mqtt://localhost:1883 bun bench/mqtt-clients.ts
 *
 * BENCH_ROUNDS (default 5), BENCH_SECONDS (per measurement and client, default 2), BENCH_SLICES
 * (slices per measurement, default 10), BENCH_PADS (payload padding in bytes, a list: default
 * `0,50,100,150,200`), BENCH_CONCURRENCY (default `1,64`), BENCH_JSON (a file for the raw
 * results). BENCH_CLIENTS (`1,10,50`) runs many clients against one server instead (see
 * bench/mqtt-fanout.ts). Brokers in Docker Desktop on macOS are reached through a port
 * forwarder with size cliffs: run it on the brokers' network, as bench/microservices.ts says.
 */
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  type ClientProxy,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import 'bunavel/microservices/mqtt';

const URL_ = process.env.BENCH_MQTT_URL ?? process.env.TEST_MQTT_URL;

if (!URL_) throw new Error('BENCH_MQTT_URL is required');

// Many clients against one server: see bench/mqtt-fanout.ts.
if (process.env.BENCH_CLIENTS) {
  const { runFanout } = await import('./mqtt-fanout');

  await runFanout();
  process.exit(0);
}

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 5);
const SECONDS = Number(process.env.BENCH_SECONDS ?? 2);
const SLICES = Number(process.env.BENCH_SLICES ?? 10);
const PADS = (process.env.BENCH_PADS ?? '0,50,100,150,200').split(',').map(Number);
const CONCURRENCY = (process.env.BENCH_CONCURRENCY ?? '1,64').split(',').map(Number);
const CLIENTS = ['bunavel', 'mqtt.js'] as const;

type ClientName = (typeof CLIENTS)[number];
const RUN = crypto.randomUUID().slice(0, 8);
const patternOf = (client: ClientName) => `bench/${RUN}/${client}/echo`;

let payload: Record<string, unknown> = {};

/** An echo server on `pattern` alone: each client's server answers its own topic only. */
function echoModule(pattern: string) {
  @Controller()
  class Echo {
    @MessagePattern(pattern)
    echo(data: unknown) {
      return data;
    }
  }
  @Module({ controllers: [Echo] })
  class EchoModule {}

  return EchoModule;
}

interface Variant {
  wire: 'native' | 'nest';
  protocolVersion: 4 | 5;
}

const variants: Variant[] = [];

for (const wire of ['native', 'nest'] as const)
  for (const protocolVersion of [4, 5] as const) variants.push({ wire, protocolVersion });

const key = (v: Variant, client: ClientName) =>
  `${v.wire} v${v.protocolVersion === 5 ? 5 : 3} ${client}`;

interface Side {
  client: ClientName;
  pattern: string;
  proxy: ClientProxy;
  close(): Promise<void>;
}

/** One client's server and proxy, connected and warmed up. */
async function connect(v: Variant, client: ClientName): Promise<Side> {
  const options = { url: URL_, client, protocolVersion: v.protocolVersion };
  const pattern = patternOf(client);
  const app = await Bunavel.createMicroservice(echoModule(pattern), {
    transport: 'MQTT',
    wire: v.wire,
    options,
  } as MicroserviceOptions);

  app.logger = { error: () => {}, warn: () => {} };
  await app.listen();
  const proxy = createClient({
    transport: 'MQTT',
    wire: v.wire,
    options,
    timeout: 30_000,
  } as Parameters<typeof createClient>[0]);

  for (let i = 0; i < 300; i++) await proxy.send(pattern, payload);

  return {
    client,
    pattern,
    proxy,
    close: async () => {
      await proxy.close();
      await app.close();
    },
  };
}

/** `concurrency` loops sending for `ms`; adds the latencies, returns the time taken. */
async function slice(side: Side, concurrency: number, ms: number, latencies: number[]) {
  const end = performance.now() + ms;

  const loop = async () => {
    while (performance.now() < end) {
      const started = performance.now();

      await side.proxy.send(side.pattern, payload);
      latencies.push(performance.now() - started);
    }
  };

  const began = performance.now();

  await Promise.all(Array.from({ length: concurrency }, loop));

  return performance.now() - began;
}

type Sample = Record<number, { rps: number; p50: number }>;

/** Both clients for one variant, measured in alternating slices; `first` starts. */
async function once(v: Variant, first: ClientName): Promise<Record<ClientName, Sample>> {
  const sides: Side[] = [];

  try {
    for (const client of first === CLIENTS[0] ? CLIENTS : [...CLIENTS].reverse())
      sides.push(await connect(v, client));

    const out = { bunavel: {}, 'mqtt.js': {} } as Record<ClientName, Sample>;

    for (const c of CONCURRENCY) {
      const lat = sides.map(() => [] as number[]);
      const took = sides.map(() => 0);

      for (let s = 0; s < SLICES; s++)
        // A B B A ...: each client goes first as often as the other.
        for (const i of s % 2 === 0 ? [0, 1] : [1, 0])
          took[i]! += await slice(sides[i]!, c, (SECONDS * 1000) / SLICES, lat[i]!);

      sides.forEach((side, i) => {
        const l = lat[i]!.sort((a, b) => a - b);

        out[side.client][c] = { rps: l.length / (took[i]! / 1000), p50: l[l.length >> 1]! };
      });
    }

    return out;
  } finally {
    for (const side of sides) await side.close();
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const results: Array<Record<string, unknown>> = [];

console.log(
  `MQTT clients: ${URL_}, ${ROUNDS} rounds, ${SECONDS}s per measurement and client in ${SLICES} alternating slices, Bun ${Bun.version}\n`,
);

for (const pad of PADS) {
  payload = {
    id: 42,
    name: 'Ada Lovelace',
    tags: ['math', 'engines'],
    active: true,
    ...(pad > 0 ? { pad: 'x'.repeat(pad) } : {}),
  };
  const samples = new Map<string, Sample[]>();

  for (let round = 0; round < ROUNDS; round++) {
    const order = round % 2 === 0 ? variants : [...variants].reverse();

    for (const v of order) {
      const both = await once(v, CLIENTS[round % 2]!);

      for (const client of CLIENTS)
        samples.set(key(v, client), [...(samples.get(key(v, client)) ?? []), both[client]]);
    }
  }

  console.log(`payload ${JSON.stringify(payload).length} bytes (pad ${pad})`);
  console.log(
    'wire    proto  c    bunavel req/s (min–max)      mqtt.js req/s (min–max)      ratio  p50 bv/mqtt.js ms',
  );

  for (const c of CONCURRENCY)
    for (const v of variants) {
      const stat = (client: ClientName) => {
        const runs = samples.get(key(v, client))!.map((r) => r[c]!);
        const rps = runs.map((r) => r.rps);

        return {
          rps: median(rps),
          min: Math.min(...rps),
          max: Math.max(...rps),
          p50: median(runs.map((r) => r.p50)),
          all: rps,
        };
      };

      const bv = stat('bunavel');
      const mj = stat('mqtt.js');
      // Each round measured both at once: the ratio is the median of the rounds' ratios.
      const ratio = median(bv.all.map((rps, i) => rps / mj.all[i]!));

      results.push({ pad, c, ...v, bunavel: bv, mqttjs: mj, ratio });
      const cell = (s: typeof bv) =>
        `${s.rps.toFixed(0).padStart(6)} (${s.min.toFixed(0)}–${s.max.toFixed(0)})`.padEnd(28);

      console.log(
        `${v.wire.padEnd(7)} ${v.protocolVersion === 5 ? '5    ' : '3.1.1'}  ${String(c).padEnd(3)}  ${cell(bv)} ${cell(mj)} ${ratio.toFixed(2).padStart(5)}  ${bv.p50.toFixed(2)}/${mj.p50.toFixed(2)}`,
      );
    }

  console.log('');
}

if (process.env.BENCH_JSON)
  await Bun.write(process.env.BENCH_JSON, JSON.stringify(results, null, 2));

process.exit(0);
