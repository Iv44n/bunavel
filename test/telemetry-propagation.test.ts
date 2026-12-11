// One trace across services: an HTTP gateway calls an orders service over TCP, which queues
// a job (TEST_REDIS_URL), and emits an audit event over RabbitMQ (TEST_RMQ_URL). Every span
// joins the gateway's trace, and log lines everywhere carry its request id and trace id.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Get, inject, Module, type Application } from 'bunavel';
import { InjectLogger, Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions, type LogCapture } from 'bunavel/logger/testing';
import {
  ClientsModule,
  EventPattern,
  injectClient,
  MessagePattern,
  Transport,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { Processor, QueueModule, queueToken, type Job } from 'bunavel/queue';
import { Metrics, Telemetry, TelemetryModule } from 'bunavel/telemetry';
import { OtlpCollector, waitFor } from './fixtures/otlp-collector';

const REDIS_URL = process.env.TEST_REDIS_URL;
const RMQ_URL = process.env.TEST_RMQ_URL;
const TRACE = '0af7651916cd43dd8448eb211c80319c';
const PARENT = 'b7ad6b7169203331';
const prefix = `obs-trace-${crypto.randomUUID().slice(0, 8)}`;
const auditQueue = `obs-audit-${crypto.randomUUID().slice(0, 8)}`;

const collector = new OtlpCollector();
const telemetry = () =>
  TelemetryModule.forRoot({
    serviceName: 'svc',
    tracing: { exporter: { endpoint: collector.url }, batch: { scheduledDelayMillis: 20 } },
  });

const audited: unknown[] = [];

@Processor('mail')
class Mailer {
  @InjectLogger() private readonly log!: Logger;
  process(job: Job) {
    this.log.info('mailing', { job: job.name });
  }
}

@Controller()
class Orders {
  @InjectLogger() private readonly log!: Logger;
  private readonly queue = REDIS_URL ? inject(queueToken('mail')) : undefined;

  @MessagePattern('order.place')
  async place(order: { id: number }) {
    this.log.info('placing', order);
    await this.queue?.add('confirm', order);

    return { placed: order.id };
  }
}

@Controller()
class Audit {
  @InjectLogger() private readonly log!: Logger;
  @EventPattern('audit')
  record(event: unknown) {
    this.log.info('audited');
    audited.push(event);
  }
}

@Controller('/checkout')
class Gateway {
  private readonly orders = injectClient('ORDERS');
  private readonly audit = RMQ_URL ? injectClient('AUDIT') : undefined;

  @Get('/')
  async checkout() {
    const out = await this.orders.send<{ placed: number }>('order.place', { id: 7 });

    await this.audit?.emit('audit', { order: 7 });

    return out;
  }
}

let gateway: Application;
let orders: MicroserviceApplication;
let audit: MicroserviceApplication | undefined;
const logs: Record<string, LogCapture> = {};

beforeAll(async () => {
  collector.start();
  @Module({
    imports: [
      telemetry(),
      LoggerModule.forRoot(testLoggerOptions()),
      ...(REDIS_URL
        ? [
            QueueModule.forRoot({ connection: REDIS_URL, prefix }),
            QueueModule.registerQueue({ name: 'mail' }),
          ]
        : []),
    ],
    controllers: [Orders],
    providers: REDIS_URL ? [Mailer] : [],
  })
  class OrdersModule {}
  orders = await Bunavel.createMicroservice(OrdersModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 0 },
  });
  logs.orders = captureLogs(orders.get(Logger));
  await orders.listen();

  if (RMQ_URL) {
    @Module({
      imports: [telemetry(), LoggerModule.forRoot(testLoggerOptions())],
      controllers: [Audit],
    })
    class AuditModule {}
    audit = await Bunavel.createMicroservice(AuditModule, {
      transport: Transport.RMQ,
      options: { urls: [RMQ_URL], queue: auditQueue },
    });
    logs.audit = captureLogs(audit.get(Logger));
    await audit.listen();
  }

  @Module({
    imports: [
      telemetry(),
      LoggerModule.forRoot(testLoggerOptions({ requestId: { trustIncoming: true } })),
      ClientsModule.register([
        {
          name: 'ORDERS',
          transport: Transport.TCP,
          options: { host: '127.0.0.1', port: orders.port! },
        },
        ...(RMQ_URL
          ? [
              {
                name: 'AUDIT',
                transport: Transport.RMQ,
                options: { urls: [RMQ_URL], queue: auditQueue },
              },
            ]
          : []),
      ]),
    ],
    controllers: [Gateway],
  })
  class GatewayModule {}
  gateway = await Bunavel.create(GatewayModule);
  logs.gateway = captureLogs(gateway.get(Logger));
  await gateway.init();
});

afterAll(async () => {
  await gateway?.close();
  await audit?.close();
  await orders?.close();
  await collector.stop();

  if (REDIS_URL) {
    const redis = new RedisClient(REDIS_URL);
    const keys = (await redis.send('KEYS', [`${prefix}:*`])) as string[];

    if (keys.length > 0) await redis.send('DEL', keys);

    redis.close();
  }
});

describe('propagation across services', () => {
  test('HTTP → TCP microservice → queue job → RMQ event: one trace, one request id', async () => {
    const res = await gateway.handle('/checkout', {
      headers: { traceparent: `00-${TRACE}-${PARENT}-01`, 'x-request-id': 'req-abc' },
    });

    expect(await res.json()).toEqual({ placed: 7 });

    if (REDIS_URL) await waitFor(() => logs.orders!.find('mailing') !== undefined, 10_000);

    if (RMQ_URL) await waitFor(() => audited.length === 1, 10_000);

    for (const app of [gateway, orders, audit]) await app?.get(Telemetry).forceFlush();

    const http = collector.span('GET /checkout')!;

    expect(http.traceId).toBe(TRACE);
    expect(http.parentSpanId).toBe(PARENT);
    const send = collector.span('send order.place')!;
    const process = collector.span('process order.place')!;

    expect(send.kind).toBe(3);
    expect(send.parentSpanId).toBe(http.spanId);
    expect(process.kind).toBe(2);
    expect(process.parentSpanId).toBe(send.spanId);
    expect(process.traceId).toBe(TRACE);

    expect(logs.gateway!.find('GET /checkout 200')?.fields.requestId).toBe('req-abc');
    const placing = logs.orders!.find('placing')!;

    expect(placing.fields).toMatchObject({
      requestId: 'req-abc',
      traceId: TRACE,
      spanId: process.spanId,
    });

    if (REDIS_URL) {
      const job = collector.span('process mail/confirm')!;

      expect(job.kind).toBe(5);
      expect(job.traceId).toBe(TRACE);
      expect(job.parentSpanId).toBe(process.spanId);
      expect(logs.orders!.find('mailing')?.fields).toMatchObject({
        requestId: 'req-abc',
        traceId: TRACE,
      });
      // The job's duration and outcome, as a metric.
      const metrics = await orders.get(Metrics).collect();
      const jobs = metrics.find((m) => m.name === 'messaging.process.duration')!;

      expect(jobs.points.map((p) => p.attributes)).toContainEqual({
        'messaging.system': 'bullmq',
        'messaging.destination.name': 'mail',
        'messaging.operation.type': 'process',
        'bunavel.outcome': 'ok',
      });
    }

    if (RMQ_URL) {
      const emit = collector.span('send audit')!;
      const consume = collector.span('process audit')!;

      expect(emit.kind).toBe(4);
      expect(consume.kind).toBe(5);
      expect(consume.parentSpanId).toBe(emit.spanId);
      expect(consume.traceId).toBe(TRACE);
      expect(logs.audit!.find('audited')?.fields).toMatchObject({
        requestId: 'req-abc',
        traceId: TRACE,
      });
    }
  });
});
