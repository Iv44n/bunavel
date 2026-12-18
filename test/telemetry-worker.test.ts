// OTLP export in a Bun Worker (`worker: true`): the same requests as the in-process exporters
// (timestamps on the main thread's clock), retries with Retry-After, aborts, flush on close(),
// a worker that fails to start, and a worker that never keeps the process alive.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  BatchSpanProcessor,
  Metrics,
  OtlpMetricExporter,
  OtlpTraceExporter,
  OtlpWorkerExporter,
  PeriodicMetricReader,
  SpanKind,
  SpanStatusCode,
  Telemetry,
  type OtlpExportSettings,
  type SpanData,
} from 'bunavel/telemetry';
import {
  ExportWorkerHost,
  exportWorkerHost,
} from '../packages/telemetry/src/export/export-worker-host';
import { toUnixNano } from '../packages/telemetry/src/export/otlp-json';
import { resolveOptions } from '../packages/telemetry/src/utils/resolve-options';
import { OtlpCollector, waitFor } from './fixtures/otlp-collector';
import { apps, cleanup, start } from './fixtures/telemetry-app';

const collectors: OtlpCollector[] = [];
const exporters: OtlpWorkerExporter[] = [];

afterEach(async () => {
  await cleanup();

  for (const e of exporters.splice(0)) await e.shutdown();

  for (const c of collectors.splice(0)) await c.stop();
});

function collector(): OtlpCollector {
  const c = new OtlpCollector().start();

  collectors.push(c);

  return c;
}

type Result = Awaited<ReturnType<OtlpWorkerExporter['export']>>;

/**
 * An export, retried only when the local collector reset the connection (now and then, under
 * a loaded test run), as the batch processor would.
 */
async function retryReset(attempt: () => Promise<Result>): Promise<Result> {
  const reset = (r: Result) =>
    !r.ok && /ECONNRESET|connection was closed/.test(String((r.error as Error)?.message));
  let result = await attempt();

  for (let i = 0; i < 2 && reset(result); i++) result = await attempt();

  return result;
}

/** A worker export, retried as above; never across a worker lost and started again. */
async function send(
  e: OtlpWorkerExporter,
  items: Parameters<OtlpWorkerExporter['export']>[0],
  host: ExportWorkerHost,
): Promise<Result> {
  const starts = host.starts;
  const running = host.running;
  const result = await retryReset(() => e.export(items, AbortSignal.timeout(2000)));

  // The one start a stopped worker needs, and no other.
  expect(host.starts - starts).toBe(running ? 0 : 1);

  return result;
}

function exporter(
  signal: 'traces' | 'metrics',
  settings: Partial<OtlpExportSettings> & { url: string },
  host?: ExportWorkerHost,
): OtlpWorkerExporter {
  const e = new OtlpWorkerExporter(
    signal,
    { headers: {}, protocol: 'http/json', timeoutMs: 2000, compression: 'gzip', ...settings },
    [{ key: 'service.name', value: { stringValue: 'svc' } }],
    host,
  );

  exporters.push(e);

  return e;
}

function span(name: string): SpanData {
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
    attributes: { n: 3 },
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
  };
}

const BATCH = {
  maxQueueSize: 100,
  maxExportBatchSize: 10,
  scheduledDelayMillis: 60_000,
  exportTimeoutMillis: 5000,
};

/** A unix-nano string as ms. */
const ms = (unixNano: string) => Number(BigInt(unixNano) / 1_000_000n);
/**
 * Now, as the main thread converts its clock for OTLP (core's epoch offset: a test file that
 * moved Date.now may have left it re-anchored off the wall clock for up to a second).
 */
const mainNow = () => ms(toUnixNano(Bun.nanoseconds()));

describe('export worker', () => {
  test('spans: gzipped JSON, times on the main thread clock, headers and resource', async () => {
    const c = collector();

    // A worker of its own, born at least 500 ms after this process: its Bun.nanoseconds() run
    // that far behind the main thread's, so a time read on its clock would be off by as much.
    await Bun.sleep(Math.max(0, 500 - performance.now()));
    const host = new ExportWorkerHost();
    const e = exporter(
      'traces',
      { url: `${c.url}/v1/traces`, headers: { 'x-api-key': 'k' } },
      host,
    );
    const s = span('GET /w');

    expect(await send(e, [s], host)).toEqual({ ok: true });
    const req = c.received[0]!;

    expect(req.encoding).toBe('gzip');
    expect(req.headers.get('x-api-key')).toBe('k');
    const out = c.span('GET /w')!;

    expect(Math.abs(ms(out.endTimeUnixNano) - ms(toUnixNano(s.endNs)))).toBeLessThan(50);
    expect(BigInt(out.endTimeUnixNano) - BigInt(out.startTimeUnixNano)).toBe(1_000_000n);
    await e.shutdown();
  });

  test('metrics: protobuf through the reader, and JSON times on the main thread clock', async () => {
    const c = collector();
    const m = new Metrics();

    m.counter('requests').add(3);
    const proto = new PeriodicMetricReader(
      () => m.collect(),
      exporter('metrics', { url: `${c.url}/v1/metrics`, protocol: 'http/protobuf' }),
      60_000,
      5000,
    );

    await proto.flush();
    expect(c.received[0]!.contentType).toBe('application/x-protobuf');
    expect(new TextDecoder().decode(c.received[0]!.body)).toContain('requests');

    const json = new PeriodicMetricReader(
      () => m.collect(),
      exporter('metrics', { url: `${c.url}/v1/metrics` }),
      60_000,
      5000,
    );

    await json.flush();
    const point = (c.received[1]!.json!.resourceMetrics as any[])[0].scopeMetrics[0].metrics[0].sum
      .dataPoints[0];

    expect(point.asInt).toBe('3');
    expect(Math.abs(ms(point.timeUnixNano) - mainNow())).toBeLessThan(200);
    expect(proto.stats).toEqual({ exports: 1, failed: 0 });
  });

  test('retries stay with the batch processor, and Retry-After comes back from the worker', async () => {
    const c = collector();
    const e = exporter('traces', { url: `${c.url}/v1/traces` });

    c.replies.push({ status: 429, retryAfter: '7' });
    const result = await e.export([span('a')], AbortSignal.timeout(2000));

    expect(result).toMatchObject({ ok: false, retryable: true, retryAfterMs: 7000 });

    // A full batch drains with retries: 503 (Retry-After 0), then 200.
    const p = new BatchSpanProcessor(e, { ...BATCH, maxExportBatchSize: 1 });

    c.replies.push({ status: 503, retryAfter: '0' });
    p.onEnd(span('retried'));
    await waitFor(() => p.stats.exported === 1);
    expect(c.received).toHaveLength(3);
    expect(c.span('retried')).toBeDefined();

    // A non-retryable status fails the batch after one attempt.
    c.replies.push(400);
    p.onEnd(span('rejected'));
    await waitFor(() => p.stats.failed === 1);
    expect(c.received).toHaveLength(4);
  });

  test('an abort resolves at once, not retryable, while the collector hangs', async () => {
    const hang = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });

    try {
      const e = exporter('traces', { url: `http://127.0.0.1:${hang.port}/v1/traces` });
      const started = Date.now();
      const result = await e.export([span('stuck')], AbortSignal.timeout(100));

      expect(result).toMatchObject({ ok: false, retryable: false });
      expect(Date.now() - started).toBeLessThan(1000);
    } finally {
      await hang.stop(true);
    }
  });

  test('the worker starts on the first export and stops with its last user', async () => {
    const c = collector();
    const host = new ExportWorkerHost();
    const traces = exporter('traces', { url: `${c.url}/v1/traces` }, host);
    const metrics = exporter('metrics', { url: `${c.url}/v1/metrics` }, host);

    expect(host.running).toBe(false);
    await send(traces, [span('one')], host);
    await send(metrics, [], host);
    expect(host.running).toBe(true);
    await traces.shutdown();
    expect(host.running).toBe(true);
    await metrics.shutdown();
    expect(host.running).toBe(false);
    // An export after shutdown goes out from the main thread: the worker isn't held again.
    expect(await retryReset(() => traces.export([span('two')], AbortSignal.timeout(2000)))).toEqual(
      { ok: true },
    );
    expect(host.running).toBe(false);
    expect(host.starts).toBe(1);
    expect(c.span('two')).toBeDefined();
    // A new exporter on the same host starts it again.
    const later = exporter('traces', { url: `${c.url}/v1/traces` }, host);

    expect(await send(later, [span('three')], host)).toEqual({ ok: true });
    expect(host.starts).toBe(2);
  });

  test("the metric reader's shutdown exports once more, then lets the worker go", async () => {
    const c = collector();
    const host = new ExportWorkerHost();
    const m = new Metrics();
    const reader = new PeriodicMetricReader(
      () => m.collect(),
      exporter('metrics', { url: `${c.url}/v1/metrics` }, host),
      60_000,
      5000,
    );

    m.counter('last').add(1);
    await reader.shutdown();
    expect(new TextDecoder().decode(c.received[0]!.body)).toContain('"last"');
    expect(host.running).toBe(false);
    // Once: a second shutdown, a flush or a start after it export nothing and start no worker.
    await reader.shutdown();
    await reader.flush();
    reader.start();
    expect(c.received).toHaveLength(1);
    expect(host.starts).toBe(1);
    expect(reader.stats).toEqual({ exports: 1, failed: 0 });
  });

  test('a worker that fails to load during a flush: the batch goes out from this thread', async () => {
    const c = collector();
    const host = new ExportWorkerHost(
      new URL('./fixtures/missing-worker.ts', import.meta.url).href,
    );
    const e = exporter('traces', { url: `${c.url}/v1/traces` }, host);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      // A flush makes one attempt: the batch must not wait for a retry.
      const p = new BatchSpanProcessor(e, BATCH);

      p.onEnd(span('flushed'));
      await p.forceFlush();
      expect(p.stats).toEqual({ exported: 1, dropped: 0, failed: 0 });
      expect(c.span('flushed')).toBeDefined();
      expect(c.received[0]!.encoding).toBe('gzip');
      expect(host.running).toBe(false);
      expect(host.unavailable).toContain('OTLP export worker failed');
      // Later batches go straight out from here, and the warning was said once.
      p.onEnd(span('later'));
      await p.shutdown();
      expect(c.span('later')).toBeDefined();
      expect(host.starts).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a Worker constructor that throws: the export goes out from this thread', async () => {
    const c = collector();
    const host = new ExportWorkerHost(undefined, () => {
      throw new Error('no workers here');
    });
    const e = exporter('traces', { url: `${c.url}/v1/traces` }, host);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      expect(await e.export([span('sync')], AbortSignal.timeout(2000))).toEqual({ ok: true });
      expect(c.span('sync')).toBeDefined();
      expect(host.unavailable).toContain('no workers here');
    } finally {
      warn.mockRestore();
    }
  });

  test('event and link attributes are normalised as on the main thread; a batch JSON cannot carry goes out from here', async () => {
    const c = collector();
    const host = new ExportWorkerHost();
    const e = exporter('traces', { url: `${c.url}/v1/traces` }, host);
    // A fixed epoch offset: both encodes convert the times alike, whatever core's clock does.
    const s: SpanData = {
      ...span('odd'),
      originMs: 1_800_000_000_000,
      attributes: {
        nan: Number.NaN,
        inf: Number.POSITIVE_INFINITY,
        ok: 1,
        // Named like the marker: just an attribute.
        __bunavelNumber: 'NaN',
      },
      events: [
        {
          name: 'row',
          timeNs: Bun.nanoseconds(),
          attributes: { id: 10n, when: new Date(0), list: [1, Number.NaN, 'x'] } as never,
        },
        {
          name: 'lookalike',
          timeNs: Bun.nanoseconds(),
          attributes: { __bunavelNumber: Number.NEGATIVE_INFINITY },
        },
      ],
      links: [
        {
          traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
          spanId: '00f067aa0ba902b8',
          attributes: { big: 2n } as never,
        },
      ],
    };

    expect(await send(e, [s], host)).toEqual({ ok: true });
    const main = new OtlpCollector().start();
    const inProcess = new OtlpTraceExporter(
      { url: `${main.url}/v1/traces`, headers: {}, protocol: 'http/protobuf', timeoutMs: 2000 },
      [{ key: 'service.name', value: { stringValue: 'svc' } }],
    );
    const viaWorker = exporter(
      'traces',
      { url: `${main.url}/v1/traces`, protocol: 'http/protobuf' },
      host,
    );

    collectors.push(main);
    // The same bytes as the main-thread encoder writes, from the worker (protobuf keeps NaN
    // and Infinity as doubles).
    expect(await retryReset(() => inProcess.export([s], AbortSignal.timeout(2000)))).toEqual({
      ok: true,
    });
    expect(await send(viaWorker, [s], host)).toEqual({ ok: true });
    expect(main.received[1]!.body).toEqual(main.received[0]!.body);
    const attributes = c.span('odd')!.attributes;

    expect(attributes.find((a) => a.key === '__bunavelNumber')!.value).toEqual({
      stringValue: 'NaN',
    });
    expect(c.span('odd')!.events![0]!.attributes).toEqual([
      { key: 'id', value: { stringValue: '10' } },
      {
        key: 'list',
        value: {
          arrayValue: {
            values: [{ stringValue: '1' }, { stringValue: 'NaN' }, { stringValue: 'x' }],
          },
        },
      },
    ]);

    // A cycle in an attribute is left out like any object, never thrown on.
    const cyclic: Record<string, unknown> = {};

    cyclic.self = cyclic;
    const looped: SpanData = {
      ...span('looped'),
      events: [{ name: 'e', timeNs: Bun.nanoseconds(), attributes: { c: cyclic } as never }],
    };

    expect(await send(e, [looped], host)).toEqual({ ok: true });
    expect(c.span('looped')!.events![0]!.attributes).toEqual([]);

    // What JSON can't carry outside attributes (a BigInt trace state from a hand-made span)
    // goes out from this thread, as the encoders there write it.
    const odd: SpanData = {
      ...span('unserialisable'),
      links: [{ traceId: s.traceId, spanId: s.spanId, traceState: 7n as never }],
    };

    expect(await retryReset(() => e.export([odd], AbortSignal.timeout(2000)))).toEqual({
      ok: true,
    });
    expect(c.span('unserialisable')).toBeDefined();
  });

  test('metrics with an Infinity boundary and a NaN attribute: as the main thread sends them', async () => {
    const c = collector();
    const host = new ExportWorkerHost();
    const m = new Metrics();

    m.histogram('h', { boundaries: [1, Number.POSITIVE_INFINITY] }).record(2, { odd: Number.NaN });
    const data = await m.collect();
    const settings = (protocol: 'http/json' | 'http/protobuf') => ({
      url: `${c.url}/v1/metrics`,
      headers: {},
      protocol,
      timeoutMs: 2000,
      compression: 'none' as const,
    });
    const resource = [{ key: 'service.name', value: { stringValue: 'svc' } }];

    // JSON, the read times left out (two encodes may convert them with a re-anchored clock).
    expect(await send(exporter('metrics', settings('http/json'), host), data, host)).toEqual({
      ok: true,
    });
    expect(
      await retryReset(() =>
        new OtlpMetricExporter(settings('http/json'), resource).export(
          data,
          AbortSignal.timeout(2000),
        ),
      ),
    ).toEqual({ ok: true });
    const strip = (body: Uint8Array) =>
      new TextDecoder().decode(body).replaceAll(/"timeUnixNano":"\d+"/g, '');

    expect(strip(c.received[0]!.body)).toBe(strip(c.received[1]!.body));

    // Protobuf from the worker keeps the doubles: the Infinity bound (field 7) and the NaN
    // attribute (AnyValue.double_value, field 4).
    expect(await send(exporter('metrics', settings('http/protobuf'), host), data, host)).toEqual({
      ok: true,
    });
    const hex = Buffer.from(c.received[2]!.body).toString('hex');

    expect(hex).toContain('39000000000000f07f');
    expect(hex).toContain('21000000000000f87f');
  });

  test('two users of one exporter: the first one out leaves the export of the other in flight alone', async () => {
    let release: () => void = () => {};

    const gate = new Promise<void>((resolve) => (release = resolve));
    let got = 0;
    const slow = Bun.serve({
      port: 0,
      fetch: async (req) => {
        await req.arrayBuffer();
        await gate;
        got++;

        return new Response('{}');
      },
    });

    try {
      const host = new ExportWorkerHost();
      const shared = exporter('traces', { url: `http://127.0.0.1:${slow.port}/v1/traces` }, host);
      const a = new BatchSpanProcessor(shared, BATCH);
      const errors: string[] = [];
      const b = new BatchSpanProcessor(shared, BATCH, (error) => errors.push(String(error)));

      b.onEnd(span('b'));
      const flushing = b.forceFlush(3000);

      await waitFor(() => host.running);
      await Bun.sleep(50);
      // A shuts down (and lets go of the worker) while B's batch is in flight.
      await a.shutdown();
      release();
      await flushing;
      expect({ stats: b.stats, errors }).toEqual({
        stats: { exported: 1, dropped: 0, failed: 0 },
        errors: [],
      });
      expect(got).toBe(1);
      // Settled and no user left: the worker is gone.
      await waitFor(() => !host.running);
    } finally {
      release();
      await slow.stop(true);
    }
  });

  test('two Telemetry instances from one set of resolved options each hold the worker', async () => {
    let release: () => void = () => {};

    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = Bun.serve({
      port: 0,
      fetch: async (req) => {
        await req.arrayBuffer();
        await gate;

        return new Response('{}');
      },
    });

    try {
      const options = resolveOptions({
        serviceName: 'two',
        tracing: {
          exporter: { endpoint: `http://127.0.0.1:${slow.port}`, worker: true },
          batch: { scheduledDelayMillis: 60_000 },
        },
        metrics: false,
      });
      const first = new Telemetry(options);
      const second = new Telemetry(options);

      second.tracer!.startSpan('in-flight', SpanKind.INTERNAL, undefined).end();
      const flushing = second.forceFlush(3000);

      await Bun.sleep(100);
      await first.shutdown();
      release();
      await flushing;
      expect(second.stats).toMatchObject({ exported: 1, dropped: 0, failed: 0 });
      // The second still holds the worker; its own shutdown lets it go.
      expect(exportWorkerHost.running).toBe(true);
      await second.shutdown();
      await waitFor(() => !exportWorkerHost.running);
    } finally {
      release();
      await slow.stop(true);
    }
  });

  test("a second shutdown(), or a flush() during shutdown, waits for the reader's last export", async () => {
    let release: () => void = () => {};

    const gate = new Promise<void>((resolve) => (release = resolve));
    const c = collector();
    const m = new Metrics();
    const reader = new PeriodicMetricReader(
      async () => {
        await gate;

        return m.collect();
      },
      exporter('metrics', { url: `${c.url}/v1/metrics` }, new ExportWorkerHost()),
      60_000,
      5000,
      (error) => errors.push(String(error)),
    );
    const errors: string[] = [];

    m.counter('final').add(1);
    const first = reader.shutdown();
    let settled = 0;
    const second = reader.shutdown().then(() => settled++);
    const flushed = reader.flush().then(() => settled++);

    await Bun.sleep(30);
    expect(settled).toBe(0);
    release();
    await Promise.all([first, second, flushed]);
    expect(settled).toBe(2);
    expect({ received: c.received.length, errors }).toEqual({ received: 1, errors: [] });
    expect(new TextDecoder().decode(c.received[0]!.body)).toContain('"final"');
  });

  test('a worker that dies after ready during a flush: the batch goes out from this thread, a new worker after a backoff', async () => {
    const c = collector();
    const host = new ExportWorkerHost(
      new URL('./fixtures/crashing-export-worker.ts', import.meta.url).href,
    );
    const e = exporter('traces', { url: `${c.url}/v1/traces` }, host);
    const p = new BatchSpanProcessor(e, BATCH);

    p.onEnd(span('crashed'));
    await p.forceFlush();
    expect(p.stats).toEqual({ exported: 1, dropped: 0, failed: 0 });
    expect(c.span('crashed')).toBeDefined();
    // Not given up on for good (it loaded), but rested: the next batch goes out from here.
    expect(host.unavailable).toBeUndefined();
    expect(host.usable).toBe(false);
    p.onEnd(span('resting'));
    await p.forceFlush();
    expect(c.span('resting')).toBeDefined();
    expect(host.starts).toBe(1);
    // After the backoff (1 s the first time), a new worker is tried.
    await Bun.sleep(1100);
    expect(host.usable).toBe(true);
    p.onEnd(span('again'));
    await p.forceFlush();
    expect(host.starts).toBe(2);
    expect(c.span('again')).toBeDefined();
  });

  test('a span that ends during the shutdown flush is exported with the rest; one after it is ignored', async () => {
    let release: () => void = () => {};

    const gate = new Promise<void>((resolve) => (release = resolve));
    const names: string[] = [];
    const slow = Bun.serve({
      port: 0,
      fetch: async (req) => {
        names.push(
          ...(new TextDecoder().decode(await req.arrayBuffer()).match(/"name":"[^"]+"/g) ?? []),
        );
        await gate;

        return new Response('{}');
      },
    });

    try {
      const p = new BatchSpanProcessor(
        exporter('traces', {
          url: `http://127.0.0.1:${slow.port}/v1/traces`,
          compression: 'none',
        }),
        BATCH,
      );

      p.onEnd(span('before'));
      const closing = p.shutdown(3000);

      await waitFor(() => names.length > 0);
      p.onEnd(span('during'));
      release();
      await closing;
      expect(p.stats).toEqual({ exported: 2, dropped: 0, failed: 0 });
      expect(names.join()).toContain('"name":"before"');
      expect(names.join()).toContain('"name":"during"');
      p.onEnd(span('after'));
      expect(p.stats).toEqual({ exported: 2, dropped: 0, failed: 0 });
    } finally {
      release();
      await slow.stop(true);
    }
  });

  test("a later shutdown() keeps to its own timeout, aborting the first one's export", async () => {
    const hang = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });

    try {
      const m = new Metrics();
      const errors: string[] = [];
      const reader = new PeriodicMetricReader(
        () => m.collect(),
        new OtlpMetricExporter(
          {
            url: `http://127.0.0.1:${hang.port}/v1/metrics`,
            headers: {},
            protocol: 'http/json',
            timeoutMs: 10_000,
          },
          [],
        ),
        60_000,
        10_000,
        (error) => errors.push(String(error)),
      );

      m.counter('stuck').add(1);
      const started = Date.now();
      const first = reader.shutdown(3000);

      await reader.shutdown(100);
      expect(Date.now() - started).toBeLessThan(1000);
      await first;
      expect(Date.now() - started).toBeLessThan(1000);
      expect(reader.stats).toEqual({ exports: 0, failed: 1 });
      expect(errors).toHaveLength(1);
    } finally {
      await hang.stop(true);
    }
  });

  test('a BigInt item of an array attribute is left out, as on the main thread', async () => {
    const c = collector();
    const host = new ExportWorkerHost();
    const now = Bun.nanoseconds();
    const data = [
      {
        name: 'g',
        type: 'gauge' as const,
        points: [
          {
            attributes: { list: [1n, 'a', Number.NaN], big: 2n } as never,
            startNs: now,
            timeNs: now,
            value: 1,
          },
        ],
      },
    ];
    const settings = {
      url: `${c.url}/v1/metrics`,
      headers: {},
      protocol: 'http/json' as const,
      timeoutMs: 2000,
      compression: 'none' as const,
    };

    expect(await send(exporter('metrics', settings, host), data, host)).toEqual({ ok: true });
    expect(
      await retryReset(() =>
        new OtlpMetricExporter(settings, [
          { key: 'service.name', value: { stringValue: 'svc' } },
        ]).export(data, AbortSignal.timeout(2000)),
      ),
    ).toEqual({ ok: true });
    const strip = (body: Uint8Array) =>
      new TextDecoder().decode(body).replaceAll(/"(start)?[tT]imeUnixNano":"\d+"/g, '');

    expect(strip(c.received[0]!.body)).toBe(strip(c.received[1]!.body));
    expect(strip(c.received[0]!.body)).toContain(
      '{"key":"list","value":{"arrayValue":{"values":[{"stringValue":"a"},{"stringValue":"NaN"}]}}}',
    );
  });

  test("a later BatchSpanProcessor shutdown() keeps to its own timeout, aborting the first one's export", async () => {
    const hang = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });

    try {
      const p = new BatchSpanProcessor(
        new OtlpTraceExporter(
          {
            url: `http://127.0.0.1:${hang.port}/v1/traces`,
            headers: {},
            protocol: 'http/json',
            timeoutMs: 10_000,
          },
          [],
        ),
        { ...BATCH, exportTimeoutMillis: 10_000 },
        () => {},
      );

      p.onEnd(span('stuck'));
      const started = Date.now();
      const first = p.shutdown(3000);

      await p.shutdown(100);
      expect(Date.now() - started).toBeLessThan(1000);
      await first;
      expect(Date.now() - started).toBeLessThan(1000);
      expect(p.stats).toEqual({ exported: 0, dropped: 0, failed: 1 });
    } finally {
      await hang.stop(true);
    }
  });

  test('a non-finite resource attribute reaches the worker intact (protobuf bytes as on the main thread)', async () => {
    const c = collector();
    const host = new ExportWorkerHost();
    const resource = [
      { key: 'service.name', value: { stringValue: 'svc' } },
      { key: 'weird', value: { doubleValue: Number.POSITIVE_INFINITY } },
    ];
    const settings = {
      url: `${c.url}/v1/traces`,
      headers: {},
      protocol: 'http/protobuf' as const,
      timeoutMs: 2000,
    };
    const s: SpanData = { ...span('res'), originMs: 1_800_000_000_000 };
    const viaWorker = new OtlpWorkerExporter('traces', settings, resource, host);

    exporters.push(viaWorker);
    expect(await send(viaWorker, [s], host)).toEqual({ ok: true });
    expect(
      await retryReset(() =>
        new OtlpTraceExporter(settings, resource).export([s], AbortSignal.timeout(2000)),
      ),
    ).toEqual({ ok: true });
    expect(c.received[0]!.body).toEqual(c.received[1]!.body);
    // AnyValue.double_value (field 4) of +Infinity.
    expect(Buffer.from(c.received[0]!.body).toString('hex')).toContain('21000000000000f07f');
  });

  test('one exporter for spans and metrics is shut down once, after both pipelines', async () => {
    const calls: string[] = [];
    const both = {
      async export(items: readonly unknown[]) {
        calls.push(`export ${items.length}`);

        return { ok: true as const };
      },
      async shutdown() {
        calls.push('shutdown');
      },
    };
    const options = resolveOptions({
      serviceName: 'both',
      tracing: { exporter: both as never, batch: { scheduledDelayMillis: 60_000 } },
      metrics: { exporter: both as never },
    });
    const telemetry = new Telemetry(options);

    telemetry.metrics!.counter('c').add(1);
    telemetry.tracer!.startSpan('s', SpanKind.INTERNAL, undefined).end();
    await telemetry.shutdown();
    await telemetry.shutdown();
    expect(calls.filter((c) => c === 'shutdown')).toHaveLength(1);
    expect(calls.at(-1)).toBe('shutdown');
    expect(calls.filter((c) => c.startsWith('export'))).toHaveLength(2);
  });

  test('TelemetryModule with worker: true: spans of requests, and close() exports what is left', async () => {
    const c = collector();
    const { app, flush } = await start({
      tracing: { exporter: { endpoint: c.url, worker: true } },
    });

    expect(app.get(Telemetry).processor).toBeDefined();
    await app.handle('/t/users/1');
    await flush();
    const first = c.span('GET /t/users/:id')!;

    expect(Math.abs(ms(first.startTimeUnixNano) - mainNow())).toBeLessThan(1000);
    await app.handle('/t/nested');
    expect(c.span('GET /t/nested')).toBeUndefined();
    await apps.pop()!.close();
    expect(c.span('GET /t/nested')).toBeDefined();
    expect(c.span('billing.inner')).toBeDefined();
  });
});

describe('export worker and process exit', () => {
  const fixture = new URL('./fixtures/telemetry-worker-exit.ts', import.meta.url).pathname;

  async function run(url: string, mode: string): Promise<{ code: number; out: string }> {
    const proc = Bun.spawn([process.execPath, fixture, url, mode], {
      stdout: 'pipe',
      stderr: 'inherit',
    });
    const timer = setTimeout(() => proc.kill(), 10_000);
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;

    clearTimeout(timer);

    return { code, out };
  }

  test('shutdown flushes through the worker, then the process exits on its own', async () => {
    const c = collector();
    const { code, out } = await run(c.url, 'shutdown');

    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ exported: 1, dropped: 0, failed: 0 });
    expect(c.span('exit-shutdown')).toBeDefined();
  });

  test('an idle worker never keeps the process alive', async () => {
    const c = collector();
    const { code, out } = await run(c.url, 'idle');

    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ ok: true });
    expect(c.span('exit-idle')).toBeDefined();
  });
});
