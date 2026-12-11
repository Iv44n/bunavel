// Regressions from the second review: an app initialized inside a span doesn't hand that
// span to its Prometheus server's scrapes or its metric export timer.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { Metrics, Telemetry, TelemetryModule, trace, type MetricData } from 'bunavel/telemetry';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

describe('metrics started inside a span', () => {
  test('scrapes and exports run outside it', async () => {
    const exported: MetricData[][] = [];

    @Module({
      imports: [
        TelemetryModule.forRoot({
          tracing: { exporter: false },
          metrics: {
            prometheus: { port: 0, hostname: '127.0.0.1' },
            interval: 50,
            exporter: { export: async (m) => (exported.push([...m]), { ok: true as const }) },
          },
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    const seen: Array<string | undefined> = [];

    await trace.startActiveSpan('bootstrap', async () => {
      await app.init();
      app.get(Metrics).observableGauge('probe', () => {
        seen.push(trace.active()?.spanContext().traceId);

        return 1;
      });
    });
    const port = app.get(Telemetry).metricsPort!;
    const scrape = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();

    expect(scrape).toContain('probe');

    for (let i = 0; i < 100 && exported.length === 0; i++) await Bun.sleep(10);

    expect(exported.length).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((id) => id === undefined)).toBe(true);
  });
});
