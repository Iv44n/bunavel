// Metric instruments and their limits, the Prometheus text format, and OTLP metric export
// (JSON with a retry, and protobuf) to a fake collector.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Metrics,
  OtlpMetricExporter,
  PeriodicMetricReader,
  renderPrometheus,
} from 'bunavel/telemetry';
import { attr, OtlpCollector } from './fixtures/otlp-collector';

const stops: Array<() => unknown> = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

describe('instruments', () => {
  test('counter, up-down counter, gauge, histogram buckets (upper bound inclusive)', async () => {
    const m = new Metrics();

    m.counter('jobs.done').add(2, { queue: 'mail' });
    m.counter('jobs.done').add(1, { queue: 'mail' });
    m.counter('jobs.done').add(-5, { queue: 'mail' }); // ignored: counters only go up
    m.upDownCounter('inflight').add(3);
    m.upDownCounter('inflight').add(-1);
    m.gauge('temp', { unit: 'Cel' }).record(21.5);
    const h = m.histogram('size', { boundaries: [10, 100] });

    for (const v of [5, 10, 11, 100, 1000]) h.record(v);

    const data = await m.collect();
    const by = (n: string) => data.find((d) => d.name === n)!;

    expect(by('jobs.done')).toMatchObject({
      type: 'sum',
      monotonic: true,
      points: [{ attributes: { queue: 'mail' }, value: 3 }],
    });
    expect(by('inflight').points[0]!.value).toBe(2);
    expect(by('temp').points[0]!.value).toBe(21.5);
    expect(by('size').points[0]!.value).toEqual({
      count: 5,
      sum: 1126,
      min: 5,
      max: 1000,
      buckets: [2, 2, 1],
    });
    expect(() => m.gauge('jobs.done')).toThrow('already exists');
  });

  test('a runaway attribute goes to one overflow series past the cardinality limit', async () => {
    const m = new Metrics(3);
    const c = m.counter('hits');

    for (let i = 0; i < 100; i++) c.add(1, { user: `u${i}` });

    const points = (await m.collect())[0]!.points;

    expect(points).toHaveLength(4);
    expect(points.find((p) => p.attributes['otel.metric.overflow'] === true)?.value).toBe(97);
    expect(c.overflowed).toBe(97);
  });
});

describe('Prometheus text format', () => {
  test('names with unit suffixes and _total, cumulative buckets, escaped labels', async () => {
    const m = new Metrics();

    m.counter('http.requests', { description: 'Requests.' }).add(2, { path: '/a"b\\c\nd' });
    m.histogram('http.server.request.duration', { unit: 's', boundaries: [0.1, 1] }).record(0.5, {
      route: '/x',
    });
    m.gauge('queue.depth', { unit: '{job}' }).record(4);
    const text = renderPrometheus(await m.collect());

    expect(text).toContain(
      '# HELP http_requests_total Requests.\n# TYPE http_requests_total counter\n',
    );
    expect(text).toContain('http_requests_total{path="/a\\"b\\\\c\\nd"} 2\n');
    expect(text).toContain('# TYPE http_server_request_duration_seconds histogram\n');
    expect(text).toContain('http_server_request_duration_seconds_bucket{route="/x",le="0.1"} 0\n');
    expect(text).toContain('http_server_request_duration_seconds_bucket{route="/x",le="1"} 1\n');
    expect(text).toContain('http_server_request_duration_seconds_bucket{route="/x",le="+Inf"} 1\n');
    expect(text).toContain('http_server_request_duration_seconds_sum{route="/x"} 0.5\n');
    expect(text).toContain('http_server_request_duration_seconds_count{route="/x"} 1\n');
    expect(text).toContain('queue_depth 4\n');
  });
});

describe('OTLP metric export', () => {
  test('JSON: sums, gauges and histograms with cumulative temporality; retried, then exported', async () => {
    const collector = new OtlpCollector().start();

    stops.push(() => collector.stop());
    collector.replies.push(503);
    const m = new Metrics();

    m.counter('c').add(1, { k: 'v' });
    m.histogram('h', { boundaries: [1] }).record(2);
    m.gauge('g').record(0.5);
    const reader = new PeriodicMetricReader(
      () => m.collect(),
      new OtlpMetricExporter(
        { url: `${collector.url}/v1/metrics`, headers: {}, protocol: 'http/json', timeoutMs: 1000 },
        [],
      ),
      60_000,
      5000,
    );

    await reader.flush();
    expect(collector.received).toHaveLength(2);
    const metrics = (collector.received[1]!.json!.resourceMetrics as any[])[0].scopeMetrics[0]
      .metrics as any[];
    const c = metrics.find((x) => x.name === 'c');

    expect(c.sum).toMatchObject({
      aggregationTemporality: 2,
      isMonotonic: true,
      dataPoints: [{ asInt: '1' }],
    });
    expect(attr(c.sum.dataPoints[0].attributes, 'k')).toBe('v');
    expect(metrics.find((x) => x.name === 'h').histogram.dataPoints[0]).toMatchObject({
      count: '1',
      sum: 2,
      bucketCounts: ['0', '1'],
      explicitBounds: [1],
    });
    expect(metrics.find((x) => x.name === 'g').gauge.dataPoints[0].asDouble).toBe(0.5);
    expect(reader.stats).toEqual({ exports: 1, failed: 0 });
  });

  test('protobuf body', async () => {
    const collector = new OtlpCollector().start();

    stops.push(() => collector.stop());
    const m = new Metrics();

    m.counter('requests').add(3);
    const reader = new PeriodicMetricReader(
      () => m.collect(),
      new OtlpMetricExporter(
        {
          url: `${collector.url}/v1/metrics`,
          headers: {},
          protocol: 'http/protobuf',
          timeoutMs: 1000,
        },
        [],
      ),
      60_000,
      5000,
    );

    await reader.flush();
    const body = collector.received[0]!;

    expect(body.contentType).toBe('application/x-protobuf');
    expect(new TextDecoder().decode(body.body)).toContain('requests');
  });
});
