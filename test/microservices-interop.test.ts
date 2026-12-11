/**
 * Wire compatibility with the reference implementation, both ways, over TCP, Redis, NATS, RabbitMQ, Kafka and MQTT. Needs
 * Node and a directory where `@nestjs/common`, `/core`, `/microservices`, `reflect-metadata`,
 * `rxjs` and `ioredis` (plus `@nats-io/transport-node` for NATS, `amqplib` and
 * `amqp-connection-manager` for RabbitMQ, `kafkajs` for Kafka, `mqtt` for MQTT, `@grpc/grpc-js` and
 * `@grpc/proto-loader` for gRPC in test/microservices-interop-grpc.test.ts) are installed:
 *
 *   npm i --prefix /tmp/nest @nestjs/common @nestjs/core @nestjs/microservices reflect-metadata rxjs ioredis @nats-io/transport-node amqplib amqp-connection-manager kafkajs mqtt @grpc/grpc-js @grpc/proto-loader
 *   TEST_NEST_DIR=/tmp/nest bun test test/microservices-interop
 *
 * The Redis cases also need TEST_REDIS_URL, the NATS cases TEST_NATS_URL, the RabbitMQ
 * cases TEST_RMQ_URL, the Kafka cases TEST_KAFKA_BROKERS, and the MQTT cases TEST_MQTT_URL.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Controller, Module } from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  type MqttContext,
  MqttRecordBuilder,
  NatsRecord,
  type NatsContext,
  RpcException,
  Transport,
  createClient,
  type ClientProxy,
  type TextCodec,
} from 'bunavel/microservices';
import { Bunavel } from 'bunavel';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { createTopics, dropTopics, kafkaOptions } from './fixtures/kafka-helpers';

const NEST_DIR = process.env.TEST_NEST_DIR;
const REDIS_URL = process.env.TEST_REDIS_URL;
const NATS_URL = process.env.TEST_NATS_URL;
const RMQ_URL = process.env.TEST_RMQ_URL;
const KAFKA_BROKERS = process.env.TEST_KAFKA_BROKERS;
const MQTT_URL = process.env.TEST_MQTT_URL;
const fixtures = join(import.meta.dir, 'fixtures', 'nest-microservices');
const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };

const events: unknown[] = [];

@Controller()
class Mirror {
  @MessagePattern({ cmd: 'sum' })
  sum(data: number[]) {
    return data.reduce((a, b) => a + b, 0);
  }
  @MessagePattern('obj')
  obj(data: unknown) {
    return { echoed: data };
  }
  @MessagePattern('stream')
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern('fail')
  fail() {
    throw new RpcException({ code: 42, message: 'nope' });
  }
  @MessagePattern('failString')
  failString() {
    throw new RpcException('plain');
  }
  @MessagePattern('crash')
  crash() {
    throw new Error('secret');
  }
  @MessagePattern('unicode')
  unicode(s: string) {
    return `${s} ✓ 日本語 🚀`;
  }
  @MessagePattern('headers', { transport: Transport.NATS })
  headers(_: unknown, ctx: NatsContext) {
    return ctx.getHeaders()?.get('x-version') ?? null;
  }
  @EventPattern('ev')
  ev(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Mirror] })
class MirrorModule {}

/** What both sides must produce for the same calls (the reference client's view). */
const expected = {
  sum: { ok: 10 },
  obj: { ok: { echoed: { a: [1, { b: null }] } } },
  stream: { ok: [0, 1, 2, 3] },
  fail: { err: { code: 42, message: 'nope' } },
  failString: { err: { status: 'error', message: 'plain' } },
  crash: { err: { status: 'error', message: 'Internal server error' } },
  unicode: { ok: 'héllo ✓ 日本語 🚀' },
  missing: { err: 'There is no matching message handler defined in the remote service.' },
  many: true,
};

const cleanup: Array<() => unknown> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

type Kind = 'tcp' | 'redis' | 'nats' | 'rmq' | 'kafka' | 'mqtt';

async function runNestClient(kind: Kind, target: string, queue = ''): Promise<unknown> {
  const child = Bun.spawn(['node', join(fixtures, 'client.cjs'), kind, target, queue], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  if (code !== 0) throw new Error(`Reference client failed (${code}): ${err}`);

  const line = out.split('\n').find((l) => l.startsWith('RESULT '));

  return JSON.parse(line!.slice('RESULT '.length));
}

async function startNestServer(kind: Kind, target: string, queue = '') {
  const child = Bun.spawn(['node', join(fixtures, 'server.cjs'), kind, target, queue], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  cleanup.push(async () => {
    child.kill('SIGTERM');
    // A Kafka server can take seconds to leave its group: don't outlast the hook.
    const killer = setTimeout(() => child.kill('SIGKILL'), 3000);

    await child.exited;
    clearTimeout(killer);
  });
  const reader = child.stdout.getReader();
  let out = '';

  while (!out.includes('READY')) {
    const { value, done } = await reader.read();

    if (done)
      throw new Error(`Reference server exited: ${await new Response(child.stderr).text()}`);

    out += new TextDecoder().decode(value);
  }

  // Keep draining stdout (events are printed there).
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

/** The bunavel client making the same calls as the reference client fixture. */
async function runBunavelClient(
  client: ClientProxy,
  kind?: 'nats' | 'mqtt',
  P = (name: string) => name,
) {
  const SUM = kind === 'mqtt' || P('sum') === 'sum' ? { cmd: P('sum') } : P('sum');
  const out: Record<string, unknown> = {};

  const settle = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: e instanceof RpcException ? e.getError() : String(e) };
    }
  };

  await settle('sum', () => client.send(SUM, [1, 2, 3, 4]).toPromise());
  await settle('obj', () => client.send(P('obj'), { a: [1, { b: null }] }).toPromise());
  await settle('stream', async () => {
    const items: unknown[] = [];

    for await (const i of client.send(P('stream'), 4)) items.push(i);

    return items;
  });
  await settle('fail', () => client.send(P('fail'), null).toPromise());
  await settle('failString', () => client.send(P('failString'), null).toPromise());
  await settle('crash', () => client.send(P('crash'), null).toPromise());
  await settle('unicode', () => client.send(P('unicode'), 'héllo').toPromise());

  if (kind === 'nats')
    await settle('headers', () =>
      client.send('headers', new NatsRecord({}, { 'x-version': '7' })).toPromise(),
    );

  if (kind === 'mqtt') {
    const record = new MqttRecordBuilder({})
      .setQoS(1)
      .setProperties({ userProperties: { 'x-version': '7' } })
      .build();

    await settle('props', () => client.send(P('props'), record).toPromise());
  }

  await settle('missing', () => client.send(P('missing'), null).toPromise());
  const many = await Promise.all(
    Array.from({ length: 200 }, (_, i) => client.send<number>(SUM, [i, 1]).toPromise()),
  );

  // Over Kafka numbers arrive as text.
  out.many = many.every((v, i) => Number(v) === i + 1);
  await client.emit(P('ev'), { hello: 'world' });

  return out;
}

/**
 * The wires a bunavel server answers a reference client on, where it can tell the formats
 * apart (TCP, NATS, RabbitMQ, Kafka, MQTT): 'nest', and the native wire with JSON or a codec of its own (the
 * reference client's unmarked requests are read, and answered, as JSON).
 */
const serverWires: Array<{ wire: 'nest' | 'native'; codec?: TextCodec }> = [
  { wire: 'nest' },
  { wire: 'native' },
  {
    wire: 'native',
    codec: {
      name: 'tilde',
      contentType: 'application/x-tilde',
      binary: false,
      encode: (value) => `~${JSON.stringify(value)}`,
      decode: (data) => JSON.parse(data.slice(1)),
    },
  },
];
const describeWire = ({ wire, codec }: (typeof serverWires)[number]) =>
  codec ? `wire ${wire}, codec ${codec.name}` : `wire ${wire}`;

const freePort = () => {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = s.port;

  s.stop(true);

  return port;
};

describe.skipIf(!NEST_DIR)('interop with @nestjs/microservices over TCP', () => {
  for (const wire of serverWires)
    test(`a reference client calls a bunavel server (${describeWire(wire)})`, async () => {
      const app = await Bunavel.createMicroservice(MirrorModule, {
        transport: Transport.TCP,
        ...wire,
        options: { host: '127.0.0.1', port: 0 },
      });

      app.logger = captureLogs().logger;
      cleanup.push(() => app.close());
      await app.listen();
      events.length = 0;
      expect(await runNestClient('tcp', String(app.port))).toEqual(expected);
      await until(() => events.length === 1);
      expect(events).toEqual([{ hello: 'world' }]);
    });

  test('a bunavel client calls a reference server', async () => {
    const port = freePort();
    const lines = await startNestServer('tcp', String(port));
    const client = createClient({
      transport: Transport.TCP,
      wire: 'nest',
      options: { host: '127.0.0.1', port },
    });

    cleanup.push(() => client.close());
    expect(await runBunavelClient(client)).toEqual(expected);
    await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
  });

  test('a native bunavel client is told the reference server needs the nest wire', async () => {
    const port = freePort();

    await startNestServer('tcp', String(port));
    const client = createClient({
      transport: Transport.TCP,
      wire: 'native',
      options: { host: '127.0.0.1', port, connectTimeout: 2000 },
    });

    cleanup.push(() => client.close());
    await expect(client.connect()).rejects.toThrow(
      `127.0.0.1:${port} did not answer the bunavel hello; a @nestjs/microservices server needs wire: 'nest'`,
    );
  });
});

describe.skipIf(!NEST_DIR || !REDIS_URL)('interop with @nestjs/microservices over Redis', () => {
  test('a reference client calls a bunavel server', async () => {
    const app = await Bunavel.createMicroservice(MirrorModule, {
      transport: Transport.REDIS,
      wire: 'nest',
      options: { url: REDIS_URL },
    });

    app.logger = captureLogs().logger;
    cleanup.push(() => app.close());
    await app.listen();
    events.length = 0;
    const result = (await runNestClient('redis', REDIS_URL!)) as Record<string, unknown>;
    // Over Redis, the reference client times out on a pattern nobody serves rather than getting an answer.
    const { missing: _m, ...rest } = expected;

    expect({ ...result, missing: undefined }).toEqual({ ...rest, missing: undefined });
    await until(() => events.length === 1);
  });

  test('a bunavel client calls a reference server', async () => {
    const lines = await startNestServer('redis', REDIS_URL!);
    const client = createClient({
      transport: Transport.REDIS,
      wire: 'nest',
      options: { url: REDIS_URL },
      timeout: 2000,
    });

    cleanup.push(() => client.close());
    const result = await runBunavelClient(client);
    const { missing: _m, ...rest } = expected;

    expect({ ...result, missing: undefined }).toEqual({ ...rest, missing: undefined });
    await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
  });
});

describe.skipIf(!NEST_DIR || !NATS_URL)('interop with @nestjs/microservices over NATS', () => {
  const noResponders =
    'Empty response. There are no subscribers listening to that message ("missing")';

  for (const wire of serverWires)
    test(`a reference client calls a bunavel server (${describeWire(wire)})`, async () => {
      const app = await Bunavel.createMicroservice(MirrorModule, {
        transport: Transport.NATS,
        ...wire,
        options: { servers: NATS_URL },
      });

      app.logger = captureLogs().logger;
      cleanup.push(() => app.close());
      await app.listen();
      events.length = 0;
      // Over NATS a pattern nobody subscribes to gets the server's "no responders" answer.
      expect(await runNestClient('nats', NATS_URL!)).toEqual({
        ...expected,
        headers: { ok: '7' },
        missing: { err: { message: noResponders, name: 'Error' } },
      });
      await until(() => events.length === 1);
      expect(events).toEqual([{ hello: 'world' }]);
    });

  // A native client with the JSON codec: its marker is ignored, the unmarked reply read as JSON.
  for (const wire of ['nest', 'native'] as const)
    test(`a bunavel client calls a reference server (wire ${wire})`, async () => {
      const lines = await startNestServer('nats', NATS_URL!);
      const client = createClient({
        transport: Transport.NATS,
        wire,
        options: { servers: NATS_URL },
      });

      cleanup.push(() => client.close());
      expect(await runBunavelClient(client, 'nats')).toEqual({
        ...expected,
        headers: { ok: '7' },
        missing: { err: `RpcConnectionError: ${noResponders}` },
      });
      await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
    });
});

describe.skipIf(!NEST_DIR || !RMQ_URL)('interop with @nestjs/microservices over RabbitMQ', () => {
  const rmqOptions = (queue: string) => ({
    urls: [RMQ_URL!],
    queue,
    queueOptions: { durable: true, autoDelete: true },
  });
  const queue = () => `bunavel-interop-${crypto.randomUUID().slice(0, 8)}`;

  for (const wire of serverWires)
    test(`a reference client calls a bunavel server (${describeWire(wire)})`, async () => {
      const q = queue();
      const app = await Bunavel.createMicroservice(MirrorModule, {
        transport: Transport.RMQ,
        ...wire,
        options: rmqOptions(q),
      });

      app.logger = captureLogs().logger;
      cleanup.push(() => app.close());
      await app.listen();
      events.length = 0;
      expect(await runNestClient('rmq', RMQ_URL!, q)).toEqual(expected);
      await until(() => events.length === 1);
      expect(events).toEqual([{ hello: 'world' }]);
    });

  // A native client with the JSON codec: its marker is ignored, the unmarked reply read as JSON.
  for (const wire of ['nest', 'native'] as const)
    test(`a bunavel client calls a reference server (wire ${wire})`, async () => {
      const q = queue();
      const lines = await startNestServer('rmq', RMQ_URL!, q);
      const client = createClient({ transport: Transport.RMQ, wire, options: rmqOptions(q) });

      cleanup.push(() => client.close());
      expect(await runBunavelClient(client)).toEqual(expected);
      await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
    });
});

describe.skipIf(!NEST_DIR || !KAFKA_BROKERS)(
  'interop with @nestjs/microservices over Kafka',
  () => {
    // Patterns are topics: namespaced per test, and created up front with their reply topics.
    const names = [
      'sum',
      'obj',
      'stream',
      'fail',
      'failString',
      'crash',
      'unicode',
      'missing',
      'ev',
    ];

    const namespace = async () => {
      const ns = `interop${crypto.randomUUID().slice(0, 8)}`;

      // The reference server fixture also reads `headers`, `props` (NATS and MQTT cases) and `trace`.
      await createTopics([...names, 'headers', 'props', 'trace'].map((n) => `${ns}.${n}`));

      return { ns, P: (name: string) => `${ns}.${name}` };
    };

    afterAll(dropTopics);

    /** The mirror module with namespaced Kafka patterns. */
    function kafkaMirror(P: (name: string) => string) {
      @Controller()
      class KafkaMirror {
        @MessagePattern(P('sum'))
        sum(data: unknown[]) {
          return data.reduce((a: number, b) => a + Number(b), 0);
        }
        @MessagePattern(P('obj'))
        obj(data: unknown) {
          return { echoed: data };
        }
        @MessagePattern(P('stream'))
        async *stream(n: number) {
          for (let i = 0; i < Number(n); i++) yield i;
        }
        @MessagePattern(P('fail'))
        fail() {
          throw new RpcException({ code: 42, message: 'nope' });
        }
        @MessagePattern(P('failString'))
        failString() {
          throw new RpcException('plain');
        }
        @MessagePattern(P('crash'))
        crash() {
          throw new Error('secret');
        }
        @MessagePattern(P('unicode'))
        unicode(s: string) {
          return `${s} ✓ 日本語 🚀`;
        }
        @EventPattern(P('ev'))
        ev(data: unknown) {
          events.push(data);
        }
      }
      @Module({ controllers: [KafkaMirror] })
      class KafkaMirrorModule {}

      return KafkaMirrorModule;
    }

    // Numbers travel as their text; nobody answers a topic no server reads, so `missing` times out.
    const kafkaExpected = (missing: unknown) => ({
      ...expected,
      sum: { ok: '10' },
      stream: { ok: ['0', '1', '2', '3'] },
      missing,
    });

    // Its unmarked records are read, and answered, the 'nest' way by a native server too.
    for (const wire of serverWires)
      test(`a reference client calls a bunavel server (${describeWire(wire)})`, async () => {
        const { ns, P } = await namespace();
        const app = await Bunavel.createMicroservice(kafkaMirror(P), {
          transport: Transport.KAFKA,
          ...wire,
          options: kafkaOptions(),
        });

        app.logger = captureLogs().logger;
        cleanup.push(() => app.close());
        await app.listen();
        events.length = 0;
        expect(await runNestClient('kafka', KAFKA_BROKERS!, ns)).toEqual(
          kafkaExpected({ err: { message: 'Timeout has occurred', name: 'TimeoutError' } }),
        );
        await until(() => events.length === 1, 10000);
        expect(events).toEqual([{ hello: 'world' }]);
      }, 90000);

    test('a bunavel client calls a reference server', async () => {
      const { ns, P } = await namespace();
      const lines = await startNestServer('kafka', KAFKA_BROKERS!, ns);
      const client = createClient({
        transport: Transport.KAFKA,
        wire: 'nest',
        options: kafkaOptions({ subscribeToResponseOf: names.slice(0, -1).map(P) }),
        timeout: 3000,
      });

      cleanup.push(() => client.close());
      const result = await runBunavelClient(client, undefined, P);

      expect(result).toEqual(
        kafkaExpected({ err: `RpcTimeoutError: No reply to "${P('missing')}" within 3000ms` }),
      );
      await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'), 10000);
    }, 90000);
  },
);

describe.skipIf(!NEST_DIR || !MQTT_URL)(
  'interop with the reference implementation over MQTT',
  () => {
    // User properties travel over MQTT 5; the server subscribes with QoS 0, so that's what arrives.
    const props = { ok: { version: '7', qos: 0 } };

    // Topics are namespaced per test: one broker serves parallel runs.
    const namespace = () => {
      const ns = `interop${crypto.randomUUID().slice(0, 8)}`;

      return { ns, P: (name: string) => `${ns}/${name}` };
    };

    /** The mirror module with namespaced MQTT patterns. */
    function mqttMirror(P: (name: string) => string) {
      @Controller()
      class MqttMirror {
        @MessagePattern({ cmd: P('sum') })
        sum(data: number[]) {
          return data.reduce((a, b) => a + b, 0);
        }
        @MessagePattern(P('obj'))
        obj(data: unknown) {
          return { echoed: data };
        }
        @MessagePattern(P('stream'))
        async *stream(n: number) {
          for (let i = 0; i < n; i++) yield i;
        }
        @MessagePattern(P('fail'))
        fail() {
          throw new RpcException({ code: 42, message: 'nope' });
        }
        @MessagePattern(P('failString'))
        failString() {
          throw new RpcException('plain');
        }
        @MessagePattern(P('crash'))
        crash() {
          throw new Error('secret');
        }
        @MessagePattern(P('unicode'))
        unicode(s: string) {
          return `${s} ✓ 日本語 🚀`;
        }
        @MessagePattern(P('props'))
        props(_: unknown, ctx: MqttContext) {
          const packet = ctx.getPacket();

          return {
            version: packet.properties?.userProperties?.['x-version'] ?? null,
            qos: packet.qos,
          };
        }
        @EventPattern(P('ev'))
        ev(data: unknown) {
          events.push(data);
        }
      }
      @Module({ controllers: [MqttMirror] })
      class MqttMirrorModule {}

      return MqttMirrorModule;
    }

    // Its requests, unmarked, are answered on <topic>/reply by a native server too.
    for (const wire of serverWires)
      test(`a reference client calls a bunavel server (${describeWire(wire)})`, async () => {
        const { ns, P } = namespace();
        const app = await Bunavel.createMicroservice(mqttMirror(P), {
          transport: Transport.MQTT,
          ...wire,
          options: { url: MQTT_URL, protocolVersion: 5 },
        });

        app.logger = captureLogs().logger;
        cleanup.push(() => app.close());
        await app.listen();
        events.length = 0;
        // Over MQTT nobody answers a topic no server subscribes to: the client times out.
        expect(await runNestClient('mqtt', MQTT_URL!, ns)).toEqual({
          ...expected,
          props,
          missing: { err: { message: 'Timeout has occurred', name: 'TimeoutError' } },
        });
        await until(() => events.length === 1);
        expect(events).toEqual([{ hello: 'world' }]);
      });

    test('a bunavel client calls a reference server', async () => {
      const { ns, P } = namespace();
      const lines = await startNestServer('mqtt', MQTT_URL!, ns);
      const client = createClient({
        transport: Transport.MQTT,
        wire: 'nest',
        options: { url: MQTT_URL, protocolVersion: 5 },
        timeout: 1500,
      });

      cleanup.push(() => client.close());
      expect(await runBunavelClient(client, 'mqtt', P)).toEqual({
        ...expected,
        props,
        missing: { err: `RpcTimeoutError: No reply to "${P('missing')}" within 1500ms` },
      });
      await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
    });

    test('a native bunavel client is told the reference server needs the nest wire', async () => {
      const { ns, P } = namespace();

      await startNestServer('mqtt', MQTT_URL!, ns);
      const client = createClient({
        transport: Transport.MQTT,
        wire: 'native',
        options: { url: MQTT_URL },
        timeout: 1500,
      });

      cleanup.push(() => client.close());
      // The reference server answers on <topic>/reply, which a native client doesn't read.
      await expect(Promise.resolve(client.send({ cmd: P('sum') }, [1]))).rejects.toThrow(
        "answered nothing on the native wire; a @nestjs/microservices server needs wire: 'nest'",
      );
    });
  },
);
