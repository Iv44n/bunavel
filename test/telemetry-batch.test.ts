// The batch span processor: batching, a bounded queue that drops and counts, retries with
// backoff against a fake collector, the export timeout and the flush on shutdown.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  BatchSpanProcessor,
  InMemorySpanExporter,
  OtlpTraceExporter,
  SpanKind,
  SpanStatusCode,
  type SpanData,
} from 'bunavel/telemetry';
import { OtlpCollector, waitFor } from './fixtures/otlp-collector';

const collectors: OtlpCollector[] = [];

afterEach(async () => {
  for (const c of collectors.splice(0)) await c.stop();
});

function collector(): OtlpCollector {
  const c = new OtlpCollector().start();

  collectors.push(c);

  return c;
}

function span(name: string, extra: Partial<SpanData> = {}): SpanData {
  const now = Bun.nanoseconds();

  return {
    name,
    kind: SpanKind.SERVER,
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    spanId: '00f067aa0ba902b7',
    parentSpanId: undefined,
    traceState: undefined,
    traceFlags: 1,
    startNs: now - 1_000_000,
    endNs: now,
    attributes: { 'http.route': '/x', n: 3, ok: true, d: 1.5, list: ['a', 'b'] },
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
    ...extra,
  };
}

describe('batch span processor', () => {
  const opts = {
    maxQueueSize: 10,
    maxExportBatchSize: 4,
    scheduledDelayMillis: 20,
    exportTimeoutMillis: 5000,
  };

  test('batches by size and delay; a full queue drops and counts', async () => {
    const exporter = new InMemorySpanExporter();
    const calls: number[] = [];
    const wrapped = {
      export: (s: readonly SpanData[]) => (calls.push(s.length), exporter.export(s)),
    };
    const p = new BatchSpanProcessor(wrapped, opts);

    for (let i = 0; i < 4; i++) p.onEnd(span(`s${i}`));

    await waitFor(() => exporter.spans.length === 4);
    expect(calls).toEqual([4]);
    p.onEnd(span('late'));
    await waitFor(() => exporter.spans.length === 5);

    for (let i = 0; i < 30; i++) p.onEnd(span(`burst${i}`));

    await p.forceFlush();
    expect(p.stats.dropped).toBeGreaterThan(0);
    expect(p.stats.exported + p.stats.dropped).toBe(35);
  });

  test('retries 503 and Retry-After, then succeeds; a 400 fails at once', async () => {
    const c = collector();

    c.replies.push(503, { status: 429, retryAfter: '0' });
    const exporter = new OtlpTraceExporter(
      { url: `${c.url}/v1/traces`, headers: {}, protocol: 'http/json', timeoutMs: 1000 },
      [],
    );
    const p = new BatchSpanProcessor(exporter, opts);

    // Exported on its schedule (a flush makes one attempt, without retries).
    p.onEnd(span('retry me'));
    await waitFor(() => p.stats.exported === 1, 5000);
    expect(c.received).toHaveLength(3);
    expect(p.stats).toEqual({ exported: 1, dropped: 0, failed: 0 });
    c.replies.push(400);
    const errors: unknown[] = [];
    const q = new BatchSpanProcessor(exporter, opts, (e) => errors.push(e));

    q.onEnd(span('bad'));
    await q.forceFlush();
    expect(q.stats.failed).toBe(1);
    expect(String(errors[0])).toContain('HTTP 400');
  });

  test('a collector that never answers is given up after the export timeout; shutdown flushes', async () => {
    const hang = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });

    try {
      const exporter = new OtlpTraceExporter(
        {
          url: `http://127.0.0.1:${hang.port}/v1/traces`,
          headers: {},
          protocol: 'http/json',
          timeoutMs: 50,
        },
        [],
      );
      const p = new BatchSpanProcessor(exporter, { ...opts, exportTimeoutMillis: 300 });

      p.onEnd(span('stuck'));
      const started = Date.now();

      await p.shutdown();
      expect(Date.now() - started).toBeLessThan(2000);
      expect(p.stats.failed).toBe(1);
      p.onEnd(span('after shutdown'));
      expect(p.stats.exported + p.stats.failed + p.stats.dropped).toBe(1);
    } finally {
      await hang.stop(true);
    }
  });
});
