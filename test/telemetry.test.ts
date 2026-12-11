// Tracing parts on their own: W3C trace context, samplers, and the OTLP encodings (JSON and
// protobuf) against a fake collector.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  alwaysOff,
  alwaysOn,
  formatTraceparent,
  OtlpTraceExporter,
  parentBased,
  parseTraceparent,
  parseTracestate,
  samplerFromName,
  SpanKind,
  SpanStatusCode,
  traceIdRatio,
  type SpanData,
} from 'bunavel/telemetry';
import { attr, OtlpCollector } from './fixtures/otlp-collector';

const collectors: OtlpCollector[] = [];

afterEach(async () => {
  for (const c of collectors.splice(0)) await c.stop();
});

function collector(): OtlpCollector {
  const c = new OtlpCollector().start();

  collectors.push(c);

  return c;
}

const TP = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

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

describe('W3C trace context', () => {
  test('traceparent round trip; invalid values rejected', () => {
    const ctx = parseTraceparent(TP)!;

    expect(ctx).toMatchObject({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      traceFlags: 1,
      isRemote: true,
    });
    expect(formatTraceparent(ctx)).toBe(TP);

    for (const bad of [
      '',
      'garbage',
      '00-00000000000000000000000000000000-00f067aa0ba902b7-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01',
      'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra',
      '00-4BF92F3577B34DA6A3CE929D0E0E473-00f067aa0ba902b7-01',
    ])
      expect(parseTraceparent(bad)).toBeUndefined();

    // A future version: its first four fields are read.
    expect(
      parseTraceparent('01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-future')
        ?.traceFlags,
    ).toBe(1);
  });

  test('tracestate passes through when valid', () => {
    expect(parseTracestate('congo=t61rcWkgMzE, rojo=00f067aa0ba902b7')).toBe(
      'congo=t61rcWkgMzE,rojo=00f067aa0ba902b7',
    );
    expect(parseTracestate('bad key=1')).toBeUndefined();
    expect(
      parseTracestate(Array.from({ length: 33 }, (_, i) => `k${i}=v`).join(',')),
    ).toBeUndefined();
  });
});

describe('samplers', () => {
  test('always, never, ratio (decided by the trace id), parent-based', () => {
    const id = (n: number) => n.toString(16).padStart(32, '0');

    expect(alwaysOn.shouldSample(id(1), undefined, 'x', SpanKind.SERVER)).toBe(true);
    expect(alwaysOff.shouldSample(id(1), undefined, 'x', SpanKind.SERVER)).toBe(false);
    const half = traceIdRatio(0.5);

    expect(
      half.shouldSample('0'.repeat(18) + '00000000000001', undefined, 'x', SpanKind.SERVER),
    ).toBe(true);
    expect(
      half.shouldSample('0'.repeat(18) + 'ffffffffffffff', undefined, 'x', SpanKind.SERVER),
    ).toBe(false);
    let hits = 0;

    for (let i = 0; i < 2000; i++)
      if (
        traceIdRatio(0.25).shouldSample(
          crypto.randomUUID().replaceAll('-', ''),
          undefined,
          'x',
          SpanKind.SERVER,
        )
      )
        hits++;

    expect(hits).toBeGreaterThan(350);
    expect(hits).toBeLessThan(650);
    const pb = parentBased(alwaysOff);

    expect(
      pb.shouldSample(
        id(1),
        { traceId: id(1), spanId: '1'.repeat(16), traceFlags: 1, isRemote: true },
        'x',
        SpanKind.SERVER,
      ),
    ).toBe(true);
    expect(
      pb.shouldSample(
        id(1),
        { traceId: id(1), spanId: '1'.repeat(16), traceFlags: 0, isRemote: true },
        'x',
        SpanKind.SERVER,
      ),
    ).toBe(false);
    expect(pb.shouldSample(id(1), undefined, 'x', SpanKind.SERVER)).toBe(false);
  });

  test('OTEL_TRACES_SAMPLER names', () => {
    expect(String(samplerFromName('parentbased_traceidratio', '0.1'))).toBe(
      'ParentBased{root=TraceIdRatioBased{0.1}}',
    );
    expect(String(samplerFromName('always_off', undefined))).toBe('AlwaysOffSampler');
    expect(() => samplerFromName('nope', undefined)).toThrow('Unknown sampler');
  });
});

describe('OTLP export', () => {
  test('JSON: resource, scope, ids as hex, times as strings, typed attributes, events, status', async () => {
    const c = collector();
    const exporter = new OtlpTraceExporter(
      {
        url: `${c.url}/v1/traces`,
        headers: { 'x-api-key': 'k' },
        protocol: 'http/json',
        timeoutMs: 1000,
      },
      [{ key: 'service.name', value: { stringValue: 'svc' } }],
    );
    const s = span('GET /x', {
      parentSpanId: 'aaaaaaaaaaaaaaaa',
      events: [
        {
          name: 'exception',
          timeNs: Bun.nanoseconds(),
          attributes: { 'exception.message': 'boom' },
        },
      ],
      status: { code: SpanStatusCode.ERROR, message: 'boom' },
    });

    expect(await exporter.export([s], AbortSignal.timeout(1000))).toEqual({ ok: true });
    const [req] = c.received;

    expect(req!.path).toBe('/v1/traces');
    expect(req!.headers.get('x-api-key')).toBe('k');
    expect(req!.contentType).toBe('application/json');
    const rs = (req!.json!.resourceSpans as Array<Record<string, any>>)[0]!;

    expect(rs.resource.attributes).toEqual([
      { key: 'service.name', value: { stringValue: 'svc' } },
    ]);
    expect(rs.scopeSpans[0].scope.name).toBe('bunavel');
    const out = c.spans()[0]!;

    expect(out).toMatchObject({
      traceId: s.traceId,
      spanId: s.spanId,
      parentSpanId: 'aaaaaaaaaaaaaaaa',
      kind: 2,
      status: { code: 2, message: 'boom' },
    });
    expect(BigInt(out.endTimeUnixNano) - BigInt(out.startTimeUnixNano)).toBeGreaterThan(900_000n);
    expect(Number(BigInt(out.startTimeUnixNano) / 1_000_000n)).toBeGreaterThan(Date.now() - 10_000);
    expect(attr(out.attributes, 'n')).toBe(3);
    expect(attr(out.attributes, 'd')).toBe(1.5);
    expect(attr(out.attributes, 'ok')).toBe(true);
    expect(out.events![0]!.name).toBe('exception');
  });

  test('protobuf: the body decodes with OTLP field numbers', async () => {
    const c = collector();
    const exporter = new OtlpTraceExporter(
      { url: `${c.url}/v1/traces`, headers: {}, protocol: 'http/protobuf', timeoutMs: 1000 },
      [{ key: 'service.name', value: { stringValue: 'svc' } }],
    );

    await exporter.export([span('GET /x')], AbortSignal.timeout(1000));
    const req = c.received[0]!;

    expect(req.contentType).toBe('application/x-protobuf');
    const root = decode(req.body);
    const resourceSpans = decode(root.get(1)![0] as Uint8Array);
    const scopeSpans = decode(resourceSpans.get(2)![0] as Uint8Array);
    const scope = decode(scopeSpans.get(1)![0] as Uint8Array);

    expect(new TextDecoder().decode(scope.get(1)![0] as Uint8Array)).toBe('bunavel');
    const s = decode(scopeSpans.get(2)![0] as Uint8Array);

    expect(Buffer.from(s.get(1)![0] as Uint8Array).toString('hex')).toBe(
      '4bf92f3577b34da6a3ce929d0e0e4736',
    );
    expect(Buffer.from(s.get(2)![0] as Uint8Array).toString('hex')).toBe('00f067aa0ba902b7');
    expect(new TextDecoder().decode(s.get(5)![0] as Uint8Array)).toBe('GET /x');
    expect(s.get(6)![0]).toBe(2n);
    expect(s.get(9)).toHaveLength(5);
  });
});

/** A tiny protobuf reader: field number to values (varints as bigint, length-delimited as bytes). */
function decode(buf: Uint8Array): Map<number, unknown[]> {
  const out = new Map<number, unknown[]>();
  let i = 0;

  const varint = () => {
    let v = 0n;
    let shift = 0n;

    for (;;) {
      const b = buf[i++]!;

      v |= BigInt(b & 0x7f) << shift;

      if (!(b & 0x80)) return v;

      shift += 7n;
    }
  };

  while (i < buf.length) {
    const key = Number(varint());
    const field = key >> 3;
    const wire = key & 7;
    let value: unknown;

    if (wire === 0) value = varint();
    else if (wire === 1) {
      value = buf.slice(i, i + 8);
      i += 8;
    } else if (wire === 5) {
      value = buf.slice(i, i + 4);
      i += 4;
    } else {
      const len = Number(varint());

      value = buf.slice(i, i + len);
      i += len;
    }

    (out.get(field) ?? out.set(field, []).get(field)!).push(value);
  }

  return out;
}
