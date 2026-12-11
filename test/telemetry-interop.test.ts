/**
 * The trace context bunavel clients add (a `headers` field in the packet) doesn't break a
 * @nestjs/microservices server: requests and events still work on the 'nest' wire.
 * Needs TEST_NEST_DIR (see microservices-interop.test.ts), and per broker its TEST_*_URL.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Bunavel, Module } from 'bunavel';
import { createClient, Transport, type ClientOptions } from 'bunavel/microservices';
import { TelemetryModule, trace } from 'bunavel/telemetry';
import { createTopics, dropTopics, kafkaOptions } from './fixtures/kafka-helpers';
import { until } from './fixtures/microservices-helpers';

const NEST_DIR = process.env.TEST_NEST_DIR;
const fixtures = join(import.meta.dir, 'fixtures', 'nest-microservices');
const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };

const cleanup: Array<() => unknown> = [];

// A Kafka reference server takes a few seconds to leave its group.
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
}, 30_000);

/** An app with tracing (nothing exported): spans started now are its, clients send their context. */
async function tracing(): Promise<void> {
  @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter: false } })] })
  class Traced {}
  const app = await Bunavel.create(Traced);

  await app.init();
  cleanup.push(() => app.close());
}

async function startNestServer(kind: string, target: string, queue = '') {
  const child = Bun.spawn(['node', join(fixtures, 'server.cjs'), kind, target, queue], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  cleanup.push(async () => {
    child.kill('SIGTERM');
    await child.exited;
  });
  const reader = child.stdout.getReader();
  let out = '';

  while (!out.includes('READY')) {
    const { value, done } = await reader.read();

    if (done)
      throw new Error(`Reference server exited: ${await new Response(child.stderr).text()}`);

    out += new TextDecoder().decode(value);
  }

  const lines: string[] = [];

  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) return;

      lines.push(...new TextDecoder().decode(value).split('\n'));
    }
  })();

  return lines;
}

const freePort = () => {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = s.port;

  s.stop(true);

  return port;
};

const cases: Array<{
  kind: string;
  label?: string;
  env?: string;
  options: (target: string, ns: string) => ClientOptions;
  target: () => string;
}> = [
  {
    kind: 'tcp',
    target: () => String(freePort()),
    options: (t) => ({
      transport: Transport.TCP,
      wire: 'nest',
      options: { host: '127.0.0.1', port: Number(t) },
    }),
  },
  {
    kind: 'redis',
    env: 'TEST_REDIS_URL',
    target: () => process.env.TEST_REDIS_URL!,
    options: (t) => ({
      transport: Transport.REDIS,
      wire: 'nest',
      options: { host: new URL(t).hostname, port: Number(new URL(t).port) },
    }),
  },
  {
    kind: 'nats',
    env: 'TEST_NATS_URL',
    target: () => process.env.TEST_NATS_URL!,
    options: (t) => ({ transport: Transport.NATS, wire: 'nest', options: { servers: t } }),
  },
  {
    kind: 'rmq',
    env: 'TEST_RMQ_URL',
    target: () => process.env.TEST_RMQ_URL!,
    options: (t, ns) => ({
      transport: Transport.RMQ,
      wire: 'nest',
      options: { urls: [t], queue: ns, queueOptions: { durable: true, autoDelete: true } },
    }),
  },
  {
    kind: 'mqtt',
    env: 'TEST_MQTT_URL',
    target: () => process.env.TEST_MQTT_URL!,
    options: (t) => ({
      transport: Transport.MQTT,
      wire: 'nest',
      options: { url: t, protocolVersion: 5 },
    }),
  },
  {
    // The JSON codec connects with MQTT 3.1.1 by default: no user properties, the field only.
    kind: 'mqtt',
    label: 'mqtt (3.1.1 client)',
    env: 'TEST_MQTT_URL',
    target: () => process.env.TEST_MQTT_URL!,
    options: (t) => ({ transport: Transport.MQTT, wire: 'nest', options: { url: t } }),
  },
  {
    // Kafka carries the context as record headers, not in the value.
    kind: 'kafka',
    env: 'TEST_KAFKA_BROKERS',
    target: () => process.env.TEST_KAFKA_BROKERS!,
    options: (_t, ns) =>
      ({
        transport: Transport.KAFKA,
        wire: 'nest',
        options: kafkaOptions({ subscribeToResponseOf: [`${ns}.sum`, `${ns}.trace`] }),
      }) as ClientOptions,
  },
];

afterAll(dropTopics);
const NEST_TOPICS = ['sum', 'obj', 'stream', 'fail', 'failString', 'crash', 'unicode'];

NEST_TOPICS.push('headers', 'props', 'trace', 'ev');

for (const c of cases) {
  describe.skipIf(!NEST_DIR || (c.env !== undefined && !process.env[c.env]))(
    `trace context to a reference server over ${c.label ?? c.kind}`,
    () => {
      test('requests and events still work with the headers field', async () => {
        const ns = `obs${crypto.randomUUID().slice(0, 8)}`;

        // The reference server reads every topic it has a handler for.
        if (c.kind === 'kafka') await createTopics(NEST_TOPICS.map((n) => `${ns}.${n}`));

        const target = c.target();
        const lines = await startNestServer(c.kind, target, ns);
        const client = createClient(c.options(target, ns) as never);

        cleanup.push(() => client.close());
        const P = (name: string) =>
          c.kind === 'mqtt' ? `${ns}/${name}` : c.kind === 'kafka' ? `${ns}.${name}` : name;

        await tracing();
        await trace.startActiveSpan('interop', async (span) => {
          expect(span?.isRecording()).toBe(true);
          const sum = await client.send(
            c.kind === 'kafka' ? P('sum') : { cmd: P('sum') },
            [1, 2, 3],
          );

          // Kafka values travel as text.
          expect(String(sum)).toBe('6');
          const seen = await client.send<string | null>(P('trace'), null);

          if (seen !== 'n/a')
            expect(seen).toMatch(new RegExp(`^00-${span!.traceId}-[0-9a-f]{16}-01$`));

          await client.emit(P('ev'), { hello: 'world' });
        });
        await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'), 10_000);
      }, 90_000);
    },
  );
}
