// Regressions from the fourth review: attribute values OpenTelemetry can't carry are dropped
// (not thrown on) when set and when encoded, and a child span never starts before its parent
// after a clock re-anchor.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  InMemorySpanExporter,
  SpanKind,
  SpanStatusCode,
  Telemetry,
  TelemetryModule,
  trace,
  type SpanData,
} from 'bunavel/telemetry';
import { encodeSpansProto } from '../packages/telemetry/src/export/otlp-proto';
import { encodeSpansJson } from '../packages/telemetry/src/export/otlp-span-json';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function traced() {
  const exporter = new InMemorySpanExporter();

  @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter } })] })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  return { app, exporter };
}

const spans = (exporter: InMemorySpanExporter) =>
  JSON.parse(encodeSpansJson(exporter.spans, [])).resourceSpans[0].scopeSpans[0].spans as Array<
    Record<string, unknown>
  >;

describe('invalid attribute values', () => {
  test('setAttribute drops null, objects and functions; BigInt and arrays are normalised', async () => {
    const { app, exporter } = await traced();

    await trace.startActiveSpan('attrs', (span) => {
      const s = span as unknown as { setAttribute(k: string, v: unknown): void };

      s.setAttribute('null', null);
      s.setAttribute('obj', { a: 1 });
      s.setAttribute('fn', () => 1);
      s.setAttribute('big', 10n);
      s.setAttribute('list', ['a', 1, null, { b: 2 }]);
      s.setAttribute('ok', 'yes');
    });
    await app.get(Telemetry).forceFlush();
    const attrs = Object.fromEntries(
      (spans(exporter)[0]!.attributes as Array<{ key: string; value: unknown }>).map((a) => [
        a.key,
        a.value,
      ]),
    );

    expect(attrs).toEqual({
      big: { stringValue: '10' },
      list: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: '1' }] } },
      ok: { stringValue: 'yes' },
    });
  });

  test('the encoders leave out what slipped past (an event or a span fed by hand)', () => {
    const bad = {
      name: 'x',
      kind: SpanKind.INTERNAL,
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      parentSpanId: undefined,
      traceState: undefined,
      traceFlags: 1,
      startNs: 1,
      endNs: 2,
      attributes: { n: null, o: { a: 1 }, f: () => 1, s: 'kept' } as never,
      events: [{ name: 'e', timeNs: 1, attributes: { n: null } as never }],
      links: [],
      status: { code: SpanStatusCode.UNSET },
      droppedAttributes: 0,
      droppedEvents: 0,
    } satisfies SpanData;
    const json = JSON.parse(encodeSpansJson([bad], []));

    expect(json.resourceSpans[0].scopeSpans[0].spans[0].attributes).toEqual([
      { key: 's', value: { stringValue: 'kept' } },
    ]);
    expect(() => encodeSpansProto([bad], [])).not.toThrow();
  });
});

describe('clock re-anchor', () => {
  test("a child span's start never precedes its parent's", async () => {
    const { app, exporter } = await traced();
    const real = Date.now;

    try {
      await trace.startActiveSpan('parent', async () => {
        // The wall clock steps back an hour; the child starts after a re-anchor.
        Date.now = () => real() - 3_600_000;
        await Bun.sleep(1100);
        await trace.startActiveSpan('child', async () => {
          await Bun.sleep(5);
        });
      });
      await app.get(Telemetry).forceFlush();
    } finally {
      Date.now = real;
    }

    const all = spans(exporter);
    const parent = all.find((s) => s.name === 'parent')!;
    const child = all.find((s) => s.name === 'child')!;

    expect(BigInt(child.startTimeUnixNano as string)).toBeGreaterThanOrEqual(
      BigInt(parent.startTimeUnixNano as string),
    );
    expect(BigInt(child.endTimeUnixNano as string)).toBeLessThanOrEqual(
      BigInt(parent.endTimeUnixNano as string),
    );
  });
});
