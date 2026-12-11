// Regressions from review: the metric export on shutdown keeps to its deadline, and huge
// integers encode as doubles.
import { describe, expect, test } from 'bun:test';
import { PeriodicMetricReader, type MetricData } from 'bunavel/telemetry';
import {
  encodeMetricsJson,
  encodeMetricsProto,
} from '../packages/telemetry/src/export/otlp-metrics';

const metric = (value: number): MetricData => ({
  name: 'm',
  type: 'gauge',
  points: [{ attributes: {}, startNs: 1, timeNs: 2, value }],
});

describe('metric export', () => {
  test('a collector that never answers: shutdown resolves by its deadline, the export counted failed', async () => {
    const errors: unknown[] = [];
    const hang = {
      export: (_m: readonly MetricData[], signal: AbortSignal) =>
        new Promise<{ ok: false; retryable: true; error: unknown }>((resolve) =>
          signal.addEventListener('abort', () =>
            resolve({ ok: false, retryable: true, error: signal.reason }),
          ),
        ),
    };
    const reader = new PeriodicMetricReader(
      async () => [metric(1)],
      hang,
      60_000,
      30_000,
      (e) => void errors.push(e),
    );

    void reader.flush(); // an export in flight
    const started = performance.now();

    await reader.shutdown(150);
    expect(performance.now() - started).toBeLessThan(400);
    // The export in flight and the last one: neither got out.
    expect(reader.stats).toEqual({ exports: 0, failed: 2 });
    expect(errors).toHaveLength(2);
  });

  test('a hung collect() still lets shutdown finish', async () => {
    const reader = new PeriodicMetricReader(
      () => new Promise<MetricData[]>(() => {}),
      { export: async () => ({ ok: true as const }) },
      60_000,
      30_000,
    );
    const started = performance.now();

    await reader.shutdown(100);
    expect(performance.now() - started).toBeLessThan(350);
    expect(reader.stats.failed).toBe(1);
  });

  test('integers past 2^53 are doubles in JSON and protobuf', () => {
    const point = (m: MetricData) =>
      JSON.parse(encodeMetricsJson([m], [])).resourceMetrics[0].scopeMetrics[0].metrics[0].gauge
        .dataPoints[0];

    expect(point(metric(1e21))).toMatchObject({ asDouble: 1e21 });
    expect(point(metric(Number.MAX_SAFE_INTEGER))).toMatchObject({
      asInt: String(Number.MAX_SAFE_INTEGER),
    });
    expect(point(metric(-1e300))).toMatchObject({ asDouble: -1e300 });
    expect(() => encodeMetricsProto([metric(1e21)], [])).not.toThrow();
  });
});
