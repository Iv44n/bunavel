// Regressions from the fifth review: observable gauges and package sources with values that
// aren't finite numbers can't break exports or the scrape, series keys can't collide, and
// Prometheus label names that sanitize alike aren't written twice.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { Metrics, TelemetryModule, type MetricData } from 'bunavel/telemetry';
import {
  encodeMetricsJson,
  encodeMetricsProto,
} from '../packages/telemetry/src/export/otlp-metrics';
import { renderPrometheus } from '../packages/telemetry/src/metrics/prometheus';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function metrics() {
  @Module({
    imports: [
      TelemetryModule.forRoot({ tracing: false, metrics: { instrument: { runtime: false } } }),
    ],
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  return app.get(Metrics);
}

describe('observable gauge values', () => {
  test('undefined, null, BigInt, NaN and null entries are dropped; exports and the scrape work', async () => {
    const m = await metrics();

    m.observableGauge('g_undefined', (() => undefined) as never);
    m.observableGauge('g_null', (() => null) as never);
    m.observableGauge('g_bigint', (() => 5n) as never);
    m.observableGauge('g_list', (() => [
      null,
      { value: Number.NaN },
      { value: 'x' },
      { value: 2, attributes: { a: 'b' } },
    ]) as never);
    const data = (await m.collect()).filter((d) => d.name.startsWith('g_'));

    expect(data.map((d) => d.name)).toEqual(['g_list']);
    expect(data[0]!.points).toEqual([
      expect.objectContaining({ value: 2, attributes: { a: 'b' } }),
    ]);
    expect(() => encodeMetricsJson(data, [])).not.toThrow();
    expect(() => encodeMetricsProto(data, [])).not.toThrow();
    expect(renderPrometheus(data)).toContain('g_list{a="b"} 2');
  });

  test('the encoders skip points that slipped past collect()', () => {
    const bad: MetricData[] = [
      {
        name: 'x',
        type: 'gauge',
        points: [{ attributes: {}, startNs: 1, timeNs: 2, value: null as never }],
      },
      {
        name: 'h',
        type: 'histogram',
        bounds: [1],
        points: [{ attributes: {}, startNs: 1, timeNs: 2, value: 3 as never }],
      },
    ];

    expect(() => encodeMetricsJson(bad, [])).not.toThrow();
    expect(() => encodeMetricsProto(bad, [])).not.toThrow();
    expect(renderPrometheus(bad)).not.toContain('null');
  });
});

describe('series keys', () => {
  test("{ a: '1' } and { a: 1 } are two series; tricky names can't collide", async () => {
    const m = await metrics();
    const c = m.counter('typed_total');

    c.add(1, { a: '1' });
    c.add(1, { a: 1 });
    c.add(1, { 'x\u0000y': 'z' });
    c.add(1, { x: 'y\u0000z' });
    const d = (await m.collect()).find((x) => x.name === 'typed_total')!;

    expect(d.points).toHaveLength(4);
  });
});

describe('Prometheus labels', () => {
  test('names that sanitize alike are written once; invalid values are left out', () => {
    const text = renderPrometheus([
      {
        name: 'p',
        type: 'gauge',
        points: [
          { attributes: { 'a.b': 1, a_b: 2, bad: null as never }, startNs: 1, timeNs: 2, value: 1 },
        ],
      },
    ]);

    expect(text).toContain('p{a_b="1"} 1');
  });
});
