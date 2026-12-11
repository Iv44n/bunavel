// Regressions from review: a flush keeps to its deadline, @Span() names follow the instance's
// class, huge integers encode as doubles, servers started inside a span don't parent every
// request to it, and static files served from JavaScript get spans.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module } from 'bunavel';
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  Span,
  SpanKind,
  SpanStatusCode,
  Telemetry,
  TelemetryModule,
  trace,
  type SpanData,
} from 'bunavel/telemetry';
import { encodeSpansJson } from '../packages/telemetry/src/export/otlp-span-json';
import { encodeSpansProto } from '../packages/telemetry/src/export/otlp-proto';

const dir = mkdtempSync(join(tmpdir(), 'bunavel-telemetry-review-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function span(attributes: SpanData['attributes'] = {}): SpanData {
  return {
    name: 'x',
    kind: SpanKind.INTERNAL,
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    parentSpanId: undefined,
    traceState: undefined,
    traceFlags: 1,
    startNs: 1,
    endNs: 2,
    attributes,
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
  };
}

describe('flush deadlines', () => {
  test('a collector that never answers: forceFlush and shutdown resolve by their deadline', async () => {
    const hang = {
      export: (_spans: readonly SpanData[], signal: AbortSignal) =>
        new Promise<{ ok: false; retryable: true; error: unknown }>((resolve) =>
          signal.addEventListener('abort', () =>
            resolve({ ok: false, retryable: true, error: signal.reason }),
          ),
        ),
    };
    const errors: number[] = [];
    const processor = new BatchSpanProcessor(
      hang,
      {
        maxQueueSize: 10_000,
        maxExportBatchSize: 512,
        scheduledDelayMillis: 1,
        exportTimeoutMillis: 30_000,
      },
      (_e, n) => void errors.push(n),
    );

    for (let i = 0; i < 2048; i++) processor.onEnd(span());

    await Bun.sleep(5); // the first batch is in flight
    let started = performance.now();

    await processor.forceFlush(150);
    expect(performance.now() - started).toBeLessThan(400);
    expect(processor.stats.failed).toBe(2048);
    expect(errors.reduce((a, b) => a + b, 0)).toBe(2048);

    for (let i = 0; i < 10; i++) processor.onEnd(span());

    started = performance.now();
    await processor.shutdown(100);
    expect(performance.now() - started).toBeLessThan(350);
    expect(processor.stats.failed).toBe(2058);
  });
});

describe('encoding', () => {
  test('integers past 2^53 are doubles in JSON and protobuf', () => {
    const attrs = { big: 1e21, max: Number.MAX_SAFE_INTEGER, neg: -1e300 };
    const json = JSON.parse(encodeSpansJson([span(attrs)], []));
    const values = Object.fromEntries(
      json.resourceSpans[0].scopeSpans[0].spans[0].attributes.map(
        (a: { key: string; value: unknown }) => [a.key, a.value],
      ),
    );

    expect(values).toEqual({
      big: { doubleValue: 1e21 },
      max: { intValue: String(Number.MAX_SAFE_INTEGER) },
      neg: { doubleValue: -1e300 },
    });
    expect(() => encodeSpansProto([span(attrs)], [])).not.toThrow();
  });
});

class Base {
  @Span() work() {
    return 1;
  }
}
class Derived extends Base {}

@Controller('/c')
class C {
  @Get('/x')
  x() {
    return 'ok';
  }
}

async function start(setup?: (app: Awaited<ReturnType<typeof Bunavel.create>>) => void) {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [TelemetryModule.forRoot({ tracing: { exporter, openTelemetryApi: false } })],
    controllers: [C],
    providers: [Base, Derived],
  })
  class M {}
  const app = await Bunavel.create(M);

  setup?.(app);
  await app.init();

  return { app, exporter };
}

describe('spans', () => {
  test('@Span() names a subclass call after the subclass', async () => {
    const { app, exporter } = await start();

    try {
      app.get(Derived).work();
      app.get(Base).work();
      app.get(Derived).work();
      await app.get(Telemetry).forceFlush();
      expect(exporter.spans.map((s) => s.name)).toEqual([
        'Derived.work',
        'Base.work',
        'Derived.work',
      ]);
    } finally {
      await app.close();
    }
  });

  test('requests to a server started inside a span start traces of their own', async () => {
    const { app, exporter } = await start();

    try {
      let port = 0;

      await trace.startActiveSpan('bootstrap', async () => {
        port = (await app.listen({ port: 0, hostname: '127.0.0.1' })).port ?? 0;
      });

      for (let i = 0; i < 2; i++) await fetch(`http://127.0.0.1:${port}/c/x`);

      await app.get(Telemetry).forceFlush();
      const boot = exporter.spans.find((s) => s.name === 'bootstrap')!;
      const requests = exporter.spans.filter((s) => s.name === 'GET /c/x');

      expect(requests).toHaveLength(2);

      for (const r of requests) {
        expect(r.parentSpanId).toBeUndefined();
        expect(r.traceId).not.toBe(boot.traceId);
      }

      expect(requests[0]!.traceId).not.toBe(requests[1]!.traceId);
    } finally {
      await app.close();
    }
  });

  test('static files served from JavaScript get a server span', async () => {
    await Bun.write(join(dir, 'a.txt'), 'hi');
    const { app, exporter } = await start((a) => a.useStaticAssets(dir, { prefix: '/assets' }));

    try {
      expect((await app.handle('/assets/a.txt')).status).toBe(200);
      await app.get(Telemetry).forceFlush();
      expect(exporter.spans.map((s) => s.name)).toEqual(['GET /assets/*']);
    } finally {
      await app.close();
    }
  });
});
