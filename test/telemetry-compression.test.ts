// OTLP request compression: off by default, `compression: 'gzip'` (Content-Encoding: gzip,
// decompressed by the fake collector), and the OTEL_EXPORTER_OTLP_*_COMPRESSION precedence.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  Metrics,
  OtlpMetricExporter,
  OtlpTraceExporter,
  PeriodicMetricReader,
  SpanKind,
  SpanStatusCode,
  type SpanData,
} from 'bunavel/telemetry';
import { otlpSettings } from '../packages/telemetry/src/utils/resolve-options';
import { OtlpCollector } from './fixtures/otlp-collector';
import { apps, cleanup, start } from './fixtures/telemetry-app';

const VARS = [
  'OTEL_EXPORTER_OTLP_COMPRESSION',
  'OTEL_EXPORTER_OTLP_TRACES_COMPRESSION',
  'OTEL_EXPORTER_OTLP_METRICS_COMPRESSION',
];
const collectors: OtlpCollector[] = [];

afterEach(async () => {
  for (const name of VARS) delete process.env[name];

  await cleanup();

  for (const c of collectors.splice(0)) await c.stop();
});

function collector(): OtlpCollector {
  const c = new OtlpCollector().start();

  collectors.push(c);

  return c;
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
    attributes: { 'http.route': '/x', note: 'x'.repeat(2000) },
    events: [],
    links: [],
    status: { code: SpanStatusCode.UNSET },
    droppedAttributes: 0,
    droppedEvents: 0,
  };
}

const GZIP_MAGIC = [0x1f, 0x8b];

describe('compression settings', () => {
  test('none by default; the general variable, then the per-signal one, then the option', () => {
    expect(otlpSettings({}, 'traces').compression).toBe('none');
    expect(otlpSettings({}, 'metrics').compression).toBe('none');

    process.env.OTEL_EXPORTER_OTLP_COMPRESSION = 'gzip';
    expect(otlpSettings({}, 'traces').compression).toBe('gzip');
    expect(otlpSettings({}, 'metrics').compression).toBe('gzip');

    process.env.OTEL_EXPORTER_OTLP_TRACES_COMPRESSION = 'none';
    expect(otlpSettings({}, 'traces').compression).toBe('none');
    expect(otlpSettings({}, 'metrics').compression).toBe('gzip');

    process.env.OTEL_EXPORTER_OTLP_COMPRESSION = 'none';
    process.env.OTEL_EXPORTER_OTLP_METRICS_COMPRESSION = 'GZIP';
    expect(otlpSettings({}, 'metrics').compression).toBe('gzip');

    // The option wins over every variable.
    expect(otlpSettings({ compression: 'none' }, 'traces').compression).toBe('none');
    process.env.OTEL_EXPORTER_OTLP_TRACES_COMPRESSION = 'none';
    expect(otlpSettings({ compression: 'gzip' }, 'traces').compression).toBe('gzip');
  });

  test('an unknown variable value is warned about once and skipped (protocol alike); an unknown option throws', () => {
    // Values of this run's own: the warnings are once per process (and --rerun-each reruns).
    const run = crypto.randomUUID().slice(0, 8);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      process.env.OTEL_EXPORTER_OTLP_COMPRESSION = `brotli-${run}`;
      expect(otlpSettings({}, 'traces').compression).toBe('none');
      expect(otlpSettings({}, 'metrics').compression).toBe('none');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain(
        `OTEL_EXPORTER_OTLP_COMPRESSION=brotli-${run}`,
      );

      // An unknown per-signal value gives way to the general variable.
      process.env.OTEL_EXPORTER_OTLP_COMPRESSION = 'gzip';
      process.env.OTEL_EXPORTER_OTLP_TRACES_COMPRESSION = `zstd-${run}`;
      expect(otlpSettings({}, 'traces').compression).toBe('gzip');
      expect(warn).toHaveBeenCalledTimes(2);

      process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf';
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL = `grpc-${run}`;
      expect(otlpSettings({}, 'traces').protocol).toBe('http/protobuf');
      expect(warn).toHaveBeenCalledTimes(3);
      expect(String(warn.mock.calls[2]![0])).toContain(
        `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=grpc-${run}`,
      );
      delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
      expect(otlpSettings({}, 'traces').protocol).toBe('http/json');
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
      delete process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL;
      delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
    }

    expect(() => otlpSettings({ compression: 'zstd' as 'gzip' }, 'traces')).toThrow(
      "compression must be 'gzip' or 'none'",
    );
  });

  test('timeout must be a finite positive number', () => {
    for (const timeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => otlpSettings({ timeout }, 'traces')).toThrow(
        'tracing.exporter.timeout must be a positive number',
      );

    expect(() => otlpSettings({ timeout: 0 }, 'metrics')).toThrow('metrics.exporter.timeout');
    expect(otlpSettings({ timeout: 250 }, 'traces').timeoutMs).toBe(250);
  });

  test('header names from options are lower-cased: ours replace theirs, never join them', () => {
    const s = otlpSettings(
      { headers: { 'Content-Type': 'text/plain', 'X-Api-Key': 'k' }, compression: 'none' },
      'traces',
    );

    expect(s.headers).toEqual({ 'content-type': 'text/plain', 'x-api-key': 'k' });
  });
});

describe('gzip on the wire', () => {
  test('spans as JSON: Content-Encoding gzip, and the body round-trips', async () => {
    const c = collector();
    const exporter = new OtlpTraceExporter(
      {
        url: `${c.url}/v1/traces`,
        headers: {},
        protocol: 'http/json',
        timeoutMs: 1000,
        compression: 'gzip',
      },
      [],
    );

    expect(await exporter.export([span('GET /x')], AbortSignal.timeout(1000))).toEqual({
      ok: true,
    });
    const req = c.received[0]!;

    expect(req.encoding).toBe('gzip');
    expect(req.contentType).toBe('application/json');
    expect([...req.raw.subarray(0, 2)]).toEqual(GZIP_MAGIC);
    expect(req.raw.length).toBeLessThan(req.body.length);
    expect(c.span('GET /x')?.spanId).toBe('00f067aa0ba902b7');
  });

  test('metrics as protobuf: gzipped, and the decompressed body decodes', async () => {
    const c = collector();
    const m = new Metrics();

    m.counter('requests').add(3);
    const reader = new PeriodicMetricReader(
      () => m.collect(),
      new OtlpMetricExporter(
        {
          url: `${c.url}/v1/metrics`,
          headers: {},
          protocol: 'http/protobuf',
          timeoutMs: 1000,
          compression: 'gzip',
        },
        [],
      ),
      60_000,
      5000,
    );

    await reader.flush();
    const req = c.received[0]!;

    expect(req.encoding).toBe('gzip');
    expect(req.contentType).toBe('application/x-protobuf');
    expect([...req.raw.subarray(0, 2)]).toEqual(GZIP_MAGIC);
    expect(new TextDecoder().decode(req.body)).toContain('requests');
  });

  test('Content-Type and Content-Encoding given in any case are replaced by the real ones', async () => {
    const c = collector();
    const headers = { 'Content-Type': 'text/plain', 'Content-Encoding': 'br', 'X-Key': 'k' };

    for (const compression of ['gzip', 'none'] as const)
      expect(
        await new OtlpTraceExporter(
          {
            url: `${c.url}/v1/traces`,
            headers,
            protocol: 'http/json',
            timeoutMs: 1000,
            compression,
          },
          [],
        ).export([span('GET /x')], AbortSignal.timeout(1000)),
      ).toEqual({ ok: true });

    expect(c.received.map((r) => [r.contentType, r.encoding, r.headers.get('x-key')])).toEqual([
      ['application/json', 'gzip', 'k'],
      ['application/json', undefined, 'k'],
    ]);
  });

  test('no compression (the default for an exporter made by hand) sends the body as is', async () => {
    const c = collector();
    const exporter = new OtlpTraceExporter(
      { url: `${c.url}/v1/traces`, headers: {}, protocol: 'http/protobuf', timeoutMs: 1000 },
      [],
    );

    expect(await exporter.export([span('GET /x')], AbortSignal.timeout(1000))).toEqual({
      ok: true,
    });
    const req = c.received[0]!;

    expect(req.encoding).toBeUndefined();
    expect(req.headers.has('content-encoding')).toBe(false);
    expect(req.raw).toEqual(req.body);
  });

  test('TelemetryModule: uncompressed by default; OTEL_EXPORTER_OTLP_TRACES_COMPRESSION=gzip or the option turns gzip on', async () => {
    const first = await start();

    await first.app.handle('/t/users/1');
    await first.flush();
    expect(first.collector.received[0]!.encoding).toBeUndefined();
    expect(first.collector.span('GET /t/users/:id')).toBeDefined();
    await apps.pop()!.close();

    process.env.OTEL_EXPORTER_OTLP_TRACES_COMPRESSION = 'gzip';
    const second = await start();

    await second.app.handle('/t/users/1');
    await second.flush();
    expect(second.collector.received[0]!.encoding).toBe('gzip');
    expect(second.collector.span('GET /t/users/:id')).toBeDefined();
    await apps.pop()!.close();
    delete process.env.OTEL_EXPORTER_OTLP_TRACES_COMPRESSION;

    const own = collector();
    const third = await start(
      { tracing: { exporter: { endpoint: own.url, compression: 'gzip' } } },
      { collector: own },
    );

    await third.app.handle('/t/users/1');
    await third.flush();
    expect(own.received[0]!.encoding).toBe('gzip');
  });
});
