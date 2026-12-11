// Regressions from the fourth review: an invalid metric attribute value is left out instead
// of breaking every later export, and a series doesn't depend on attribute key order.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { Metrics, TelemetryModule } from 'bunavel/telemetry';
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

describe('metric attributes', () => {
  test('null, objects and functions are left out; exports keep working', async () => {
    const m = await metrics();
    const c = m.counter('bad_total');

    c.add(1, { ok: 'a', n: null, o: { x: 1 }, f: () => 1 } as never);
    m.observableGauge('gauge', () => [{ value: 1, attributes: { n: null } as never }]);
    const data = (await m.collect()).filter((d) => d.name === 'bad_total' || d.name === 'gauge');

    expect(data.find((d) => d.name === 'bad_total')!.points[0]!.attributes).toEqual({ ok: 'a' });
    expect(() => encodeMetricsJson(data, [])).not.toThrow();
    expect(() => encodeMetricsProto(data, [])).not.toThrow();
    expect(() => renderPrometheus(data)).not.toThrow();
  });

  test('the same attributes in another key order are one series', async () => {
    const m = await metrics();
    const c = m.counter('ordered_total');

    c.add(1, { route: '/a', method: 'GET' });
    c.add(2, { method: 'GET', route: '/a' });
    const d = (await m.collect()).find((x) => x.name === 'ordered_total')!;

    expect(d.points).toHaveLength(1);
    expect(d.points[0]!.value).toBe(3);
  });
});
