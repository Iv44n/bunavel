// Regressions from the third review: a cumulative series keeps its start time across exports
// whatever the clock does, and the in-app Prometheus endpoint refuses a route of the same path.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module } from 'bunavel';
import { Metrics, TelemetryModule, type MetricData } from 'bunavel/telemetry';
import { encodeMetricsJson } from '../packages/telemetry/src/export/otlp-metrics';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

describe('cumulative series', () => {
  test('startTimeUnixNano is the same on every export, across a clock re-anchor', async () => {
    @Module({
      imports: [
        TelemetryModule.forRoot({
          tracing: false,
          metrics: { instrument: { runtime: false } },
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    const metrics = app.get(Metrics);

    metrics.counter('jobs_total').add(1);

    const startOf = async () => {
      const data: MetricData[] = (await metrics.collect()).filter((m) => m.name === 'jobs_total');

      return JSON.parse(encodeMetricsJson(data, [])).resourceMetrics[0].scopeMetrics[0].metrics[0]
        .sum.dataPoints[0].startTimeUnixNano as string;
    };

    const first = await startOf();
    const real = Date.now;

    try {
      Date.now = () => real() + 3_600_000;
      await Bun.sleep(1100);
      metrics.counter('jobs_total').add(1);
      expect(await startOf()).toBe(first);
    } finally {
      Date.now = real;
    }
  });
});

describe('the in-app Prometheus endpoint', () => {
  test('fails clearly when a route already answers its path', async () => {
    @Controller('/metrics')
    class Mine {
      @Get('/')
      mine() {
        return 'mine';
      }
    }
    @Module({
      imports: [TelemetryModule.forRoot({ tracing: false, metrics: { prometheus: true } })],
      controllers: [Mine],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await expect(app.init()).rejects.toThrow(/Duplicate route GET \/metrics.*Metrics/);
  });
});
