// A span link's trace flags (the crash span links the span that was running) reach the
// collector on every export path: OTLP JSON and protobuf from the main thread, and from the
// export worker.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  OtlpTraceExporter,
  OtlpWorkerExporter,
  SpanKind,
  SpanStatusCode,
  type SpanData,
} from 'bunavel/telemetry';
import { OtlpCollector } from './fixtures/otlp-collector';

const collectors: OtlpCollector[] = [];

afterEach(async () => {
  for (const c of collectors.splice(0)) await c.stop();
});

function collector(): OtlpCollector {
  const c = new OtlpCollector().start();

  collectors.push(c);

  return c;
}

const resource = [{ key: 'service.name', value: { stringValue: 'svc' } }];

function linked(): SpanData {
  const now = Bun.nanoseconds();

  return {
    name: 'uncaughtException',
    kind: SpanKind.INTERNAL,
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    spanId: '00f067aa0ba902b7',
    parentSpanId: undefined,
    traceState: undefined,
    traceFlags: 1,
    startNs: now - 1000,
    endNs: now,
    attributes: {},
    events: [],
    links: [
      {
        traceId: '0af7651916cd43dd8448eb211c80319c',
        spanId: 'b7ad6b7169203331',
        traceFlags: 1,
        traceState: 'k=v',
      },
    ],
    status: { code: SpanStatusCode.ERROR },
    droppedAttributes: 0,
    droppedEvents: 0,
  };
}

type JsonLink = { flags?: number; traceState?: string };

function jsonLink(c: OtlpCollector): JsonLink {
  const body = c.received[0]!.json as {
    resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ links: JsonLink[] }> }> }>;
  };

  return body.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.links[0]!;
}

/** A tiny protobuf reader: field number to values (varints as bigint, the rest as bytes). */
function decode(buf: Uint8Array): Map<number, unknown[]> {
  const out = new Map<number, unknown[]>();
  let i = 0;

  const varint = (): bigint => {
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
    const wire = key & 7;
    let value: unknown;

    if (wire === 0) value = varint();
    else {
      const len = wire === 1 ? 8 : wire === 5 ? 4 : Number(varint());

      value = buf.slice(i, i + len);
      i += len;
    }

    (out.get(key >> 3) ?? out.set(key >> 3, []).get(key >> 3)!).push(value);
  }

  return out;
}

describe('link flags', () => {
  test('OTLP JSON from the main thread', async () => {
    const c = collector();
    const exporter = new OtlpTraceExporter(
      { url: `${c.url}/v1/traces`, headers: {}, protocol: 'http/json', timeoutMs: 1000 },
      resource,
    );

    await exporter.export([linked()], AbortSignal.timeout(1000));

    expect(jsonLink(c)).toMatchObject({ flags: 1, traceState: 'k=v' });
  });

  test('OTLP protobuf from the main thread: field 6 of the link', async () => {
    const c = collector();
    const exporter = new OtlpTraceExporter(
      { url: `${c.url}/v1/traces`, headers: {}, protocol: 'http/protobuf', timeoutMs: 1000 },
      resource,
    );

    await exporter.export([linked()], AbortSignal.timeout(1000));
    const root = decode(c.received[0]!.body);
    const resourceSpans = decode(root.get(1)![0] as Uint8Array);
    const scopeSpans = decode(resourceSpans.get(2)![0] as Uint8Array);
    const span = decode(scopeSpans.get(2)![0] as Uint8Array);
    const link = decode(span.get(13)![0] as Uint8Array);
    const flags = link.get(6)![0] as Uint8Array;

    expect(new DataView(flags.buffer, flags.byteOffset, 4).getUint32(0, true)).toBe(1);
  });

  for (const protocol of ['http/json', 'http/protobuf'] as const) {
    test(`from the export worker (${protocol})`, async () => {
      const c = collector();
      const exporter = new OtlpWorkerExporter(
        'traces',
        { url: `${c.url}/v1/traces`, headers: {}, protocol, timeoutMs: 2000, compression: 'none' },
        resource,
      );

      try {
        const result = await exporter.export([linked()], AbortSignal.timeout(5000));

        expect(result.ok).toBe(true);

        if (protocol === 'http/json') expect(jsonLink(c)).toMatchObject({ flags: 1 });
        else {
          const root = decode(c.received[0]!.body);
          const resourceSpans = decode(root.get(1)![0] as Uint8Array);
          const scopeSpans = decode(resourceSpans.get(2)![0] as Uint8Array);
          const link = decode(
            decode(scopeSpans.get(2)![0] as Uint8Array).get(13)![0] as Uint8Array,
          );
          const flags = link.get(6)![0] as Uint8Array;

          expect(new DataView(flags.buffer, flags.byteOffset, 4).getUint32(0, true)).toBe(1);
        }
      } finally {
        await exporter.shutdown?.();
      }
    });
  }
});
