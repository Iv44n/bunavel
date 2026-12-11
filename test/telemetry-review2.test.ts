// Regressions from the second review: flushes make one attempt and a refused connection
// isn't retried, a stream left early isn't a failed call, a client's emits get no access
// line, fetch() with bad headers rejects, remote parents are flagged, and OTLP times follow
// a clock step.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Application } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { createClient, EventPattern, MessagePattern, Transport } from 'bunavel/microservices';
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  OtlpTraceExporter,
  SpanKind,
  SpanStatusCode,
  Telemetry,
  TelemetryModule,
  trace,
  type SpanData,
} from 'bunavel/telemetry';
import { toUnixNano } from '../packages/telemetry/src/export/otlp-json';
import { encodeSpansJson } from '../packages/telemetry/src/export/otlp-span-json';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

function span(extra: Partial<SpanData> = {}): SpanData {
  return {
    name: 'x',
    kind: SpanKind.SERVER,
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    parentSpanId: 'c'.repeat(16),
    traceState: undefined,
    traceFlags: 1,
    startNs: 1,
    endNs: 2,
    attributes: {},
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
    ...extra,
  };
}

const batch = {
  maxQueueSize: 100,
  maxExportBatchSize: 10,
  scheduledDelayMillis: 5,
  exportTimeoutMillis: 30_000,
};

describe('export retries', () => {
  test('forceFlush makes one attempt per batch, no backoff', async () => {
    let attempts = 0;
    const exporter = {
      export: async () => {
        attempts++;

        return { ok: false as const, retryable: true, error: new Error('503') };
      },
    };
    const processor = new BatchSpanProcessor(exporter, { ...batch, scheduledDelayMillis: 60_000 });

    processor.onEnd(span());
    const started = performance.now();

    await processor.forceFlush(5000);
    expect(attempts).toBe(1);
    expect(performance.now() - started).toBeLessThan(200);
    expect(processor.stats.failed).toBe(1);
  });

  test('a refused connection is not retried within an export', async () => {
    const exporter = new OtlpTraceExporter(
      { url: 'http://127.0.0.1:1/v1/traces', headers: {}, protocol: 'http/json', timeoutMs: 5000 },
      [],
    );
    const processor = new BatchSpanProcessor(exporter, batch);
    const started = performance.now();

    for (let i = 0; i < 10; i++) processor.onEnd(span()); // a full batch: exported now

    for (let i = 0; i < 100 && processor.stats.failed === 0; i++) await Bun.sleep(10);

    expect(processor.stats.failed).toBe(10);
    expect(performance.now() - started).toBeLessThan(800);
  });
});

describe('encoding', () => {
  test('a remote parent sets flag 0x200', () => {
    const flags = (s: SpanData) =>
      JSON.parse(encodeSpansJson([s], [])).resourceSpans[0].scopeSpans[0].spans[0].flags;

    expect(flags(span({ parentRemote: true }))).toBe(0x301);
    expect(flags(span())).toBe(0x101);
  });

  test('timeUnixNano follows a step of the system clock within a second', async () => {
    const real = Date.now;

    try {
      Date.now = () => real() + 3_600_000;
      await Bun.sleep(1100);
      const ms = Number(toUnixNano(Bun.nanoseconds()).slice(0, -6));

      expect(Math.abs(ms - Date.now())).toBeLessThan(50);
    } finally {
      Date.now = real;
    }
  });
});

describe('client calls', () => {
  async function apps(ns: string) {
    @Controller()
    class Server {
      @MessagePattern(`${ns}.count`)
      async *count(n: number) {
        for (let i = 0; i < n; i++) {
          await Bun.sleep(2);
          yield i;
        }
      }
      @EventPattern(`${ns}.ev`)
      ev() {}
    }
    @Module({ controllers: [Server] })
    class ServerModule {}
    const server = await Bunavel.createMicroservice(ServerModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });

    opened.push(server);
    await server.listen();
    const client = createClient({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: server.port },
    });

    opened.push(client);
    const exporter = new InMemorySpanExporter();

    @Controller('/go')
    class Go {
      @Get('/stream')
      async stream() {
        for await (const i of client.send<number>(`${ns}.count`, 100)) if (i === 2) break;

        return 'ok';
      }
      @Get('/emit')
      async emit() {
        await client.emit(`${ns}.ev`, {});

        return 'ok';
      }
    }
    @Module({
      imports: [
        LoggerModule.forRoot(testLoggerOptions({ accessLog: { events: true, rpc: true } })),
        TelemetryModule.forRoot({ tracing: { exporter } }),
      ],
      controllers: [Go],
    })
    class CallerModule {}
    const caller: Application = await Bunavel.create(CallerModule);

    opened.push(caller);
    await caller.init();

    return { caller, exporter };
  }

  test('leaving a streamed reply early is not a failed call', async () => {
    const ns = `c${crypto.randomUUID().slice(0, 8)}`;
    const { caller, exporter } = await apps(ns);

    expect((await caller.handle('/go/stream')).status).toBe(200);
    await caller.get(Telemetry).forceFlush();
    const call = exporter.spans.find((s) => s.kind === SpanKind.CLIENT)!;

    expect(call.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(call.attributes['bunavel.reply.abandoned']).toBe(true);
  });

  test("the client's own emits get no access line", async () => {
    const ns = `c${crypto.randomUUID().slice(0, 8)}`;
    const { caller } = await apps(ns);
    const logs = captureLogs(caller.get(Logger));

    await caller.handle('/go/emit');
    expect(logs.records.filter((r) => r.context === 'event')).toEqual([]);
    expect(logs.find('GET /go/emit 200')).toBeDefined();
  });

  test('trace.fetch() with headers fetch() refuses rejects, and the call ends failed', async () => {
    const exporter = new InMemorySpanExporter();

    @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter } })] })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    await trace.startActiveSpan('outer', async () => {
      const call = trace.fetch('http://127.0.0.1:1/', { headers: { 'bad name': 'x' } });

      expect(call).toBeInstanceOf(Promise);
      await expect(call).rejects.toThrow();
    });
    await app.get(Telemetry).forceFlush();
    const fetchSpan = exporter.spans.find((s) => s.kind === SpanKind.CLIENT)!;

    expect(fetchSpan.status.code).toBe(SpanStatusCode.ERROR);
  });
});
