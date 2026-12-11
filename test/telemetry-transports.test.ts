/**
 * Trace context and request id from a bunavel client to a bunavel server, on every
 * transport: a request (and an event, where there are events) handled on the server logs
 * the caller's trace id and request id. TCP and gRPC always run; the brokers need their
 * TEST_*_URL (TEST_KAFKA_BROKERS for Kafka).
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Application } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import {
  createClient,
  EventPattern,
  GrpcMethod,
  MessagePattern,
  Transport,
  type ClientGrpc,
  type ClientOptions,
  type ClientProxy,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { InMemorySpanExporter, TelemetryModule } from 'bunavel/telemetry';
import { heroProto } from './fixtures/grpc-helpers';
import { createTopics, dropTopics, kafkaOptions } from './fixtures/kafka-helpers';
import { until } from './fixtures/microservices-helpers';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
}, 30_000);
afterAll(dropTopics);

const env = process.env;
const observability = () => [
  LoggerModule.forRoot(testLoggerOptions()),
  TelemetryModule.forRoot({ tracing: { exporter: new InMemorySpanExporter() } }),
];

interface Case {
  name: string;
  skip?: boolean;
  server: (ns: string) => MicroserviceOptions;
  client: (ns: string, port: number | undefined) => ClientOptions;
  events?: boolean;
  setup?: (ns: string) => Promise<void>;
}

const grpcOptions = { package: 'hero', protoPath: heroProto };
const cases: Case[] = [
  {
    name: 'tcp',
    server: () => ({ transport: Transport.TCP, options: { host: '127.0.0.1', port: 0 } }),
    client: (_ns, port) => ({ transport: Transport.TCP, options: { host: '127.0.0.1', port } }),
    events: true,
  },
  {
    name: 'redis pub/sub',
    skip: !env.TEST_REDIS_URL,
    server: () => ({ transport: Transport.REDIS, options: { url: env.TEST_REDIS_URL } }),
    client: () => ({ transport: Transport.REDIS, options: { url: env.TEST_REDIS_URL } }),
    events: true,
  },
  {
    name: 'redis streams',
    skip: !env.TEST_REDIS_URL,
    server: (ns) => ({
      transport: Transport.REDIS,
      options: { url: env.TEST_REDIS_URL, streams: { prefix: `bvtest:${ns}`, block: 100 } },
    }),
    client: (ns) => ({
      transport: Transport.REDIS,
      options: { url: env.TEST_REDIS_URL, streams: { prefix: `bvtest:${ns}` } },
    }),
    events: true,
  },
  {
    name: 'nats',
    skip: !env.TEST_NATS_URL,
    server: () => ({ transport: Transport.NATS, options: { servers: env.TEST_NATS_URL } }),
    client: () => ({ transport: Transport.NATS, options: { servers: env.TEST_NATS_URL } }),
    events: true,
  },
  {
    name: 'rmq',
    skip: !env.TEST_RMQ_URL,
    server: (ns) => ({
      transport: Transport.RMQ,
      options: {
        urls: [env.TEST_RMQ_URL!],
        queue: ns,
        queueOptions: { durable: true, autoDelete: true },
      },
    }),
    client: (ns) => ({
      transport: Transport.RMQ,
      options: {
        urls: [env.TEST_RMQ_URL!],
        queue: ns,
        queueOptions: { durable: true, autoDelete: true },
      },
    }),
    events: true,
  },
  {
    name: 'mqtt',
    skip: !env.TEST_MQTT_URL,
    server: () => ({ transport: Transport.MQTT, options: { url: env.TEST_MQTT_URL } }),
    client: () => ({ transport: Transport.MQTT, options: { url: env.TEST_MQTT_URL } }),
    events: true,
  },
  {
    name: 'kafka',
    skip: !env.TEST_KAFKA_BROKERS,
    setup: (ns) => createTopics([`${ns}.sum`, `${ns}.ev`]),
    server: () => ({ transport: Transport.KAFKA, options: kafkaOptions() }),
    client: (ns) => ({
      transport: Transport.KAFKA,
      options: kafkaOptions({ subscribeToResponseOf: [`${ns}.sum`] }),
    }),
    events: true,
  },
  {
    name: 'grpc',
    server: () => ({
      transport: Transport.GRPC,
      options: { url: '127.0.0.1:0', ...grpcOptions },
    }),
    client: (_ns, port) => ({
      transport: Transport.GRPC,
      options: { url: `127.0.0.1:${port}`, ...grpcOptions },
    }),
  },
];

/** The server: logs a line in each handler, with whatever ids the call it runs in has. */
async function startServer(c: Case, ns: string) {
  @Controller()
  class Handlers {
    @MessagePattern(`${ns}.sum`)
    sum(values: number[]) {
      server.get(Logger).info('handled request');

      return values.reduce((a, b) => a + Number(b), 0);
    }
    @EventPattern(`${ns}.ev`)
    ev() {
      server.get(Logger).info('handled event');
    }
    @GrpcMethod('HeroService', 'FindOne')
    findOne(req: { id: number }) {
      server.get(Logger).info('handled request');

      return { id: req.id, name: 'hero' };
    }
  }
  @Module({ imports: observability(), controllers: [Handlers] })
  class ServerModule {}
  const server = await Bunavel.createMicroservice(ServerModule, c.server(ns));

  opened.push(server);
  const logs = captureLogs(server.get(Logger));

  await server.listen();

  return { server, logs };
}

/** The caller: an HTTP app whose route makes the calls, so they carry its request id and trace. */
async function startCaller(c: Case, ns: string, client: ClientProxy) {
  @Controller('/go')
  class Go {
    @Get('/')
    async go() {
      if (c.name === 'grpc') {
        const heroes = (client as ClientGrpc).getService<{
          findOne(r: { id: number }): PromiseLike<unknown>;
        }>('HeroService');

        return heroes.findOne({ id: 1 });
      }

      const sum = await client.send(`${ns}.sum`, [1, 2]);

      if (c.events) await client.emit(`${ns}.ev`, { at: 1 });

      return { sum };
    }
  }
  @Module({ imports: observability(), controllers: [Go] })
  class CallerModule {}
  const app: Application = await Bunavel.create(CallerModule);

  opened.push(app);
  await app.init();

  return app;
}

for (const c of cases) {
  describe.skipIf(c.skip === true)(`bunavel to bunavel over ${c.name}`, () => {
    test('the server sees the caller trace id and request id', async () => {
      const ns = `prop${crypto.randomUUID().slice(0, 8)}`;

      await c.setup?.(ns);
      const { server, logs } = await startServer(c, ns);
      const client = createClient({ ...c.client(ns, server.port), timeout: 15_000 } as never);

      opened.push(client);
      const caller = await startCaller(c, ns, client);
      const callerLogs = captureLogs(caller.get(Logger));
      const res = await caller.handle('/go');

      expect(res.status).toBe(200);
      const access = callerLogs.find('GET /go 200')!.fields;

      expect(access.traceId).toBeString();
      const handled = logs.find('handled request')!.fields;

      expect(handled.requestId).toBe(access.requestId);
      expect(handled.traceId).toBe(access.traceId);

      if (c.events) {
        await until(() => logs.find('handled event') !== undefined, 15_000);
        const event = logs.find('handled event')!.fields;

        expect(event.requestId).toBe(access.requestId);
        expect(event.traceId).toBe(access.traceId);
      }
    }, 60_000);
  });
}
