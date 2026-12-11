// Regressions from the sixth review: Prometheus label names never keep `:`, metric names that
// sanitize alike don't repeat `# TYPE`, and a histogram's `le` can't come from an attribute.
import { describe, expect, test } from 'bun:test';
import type { MetricData } from 'bunavel/telemetry';
import { renderPrometheus } from '../packages/telemetry/src/metrics/prometheus';

const point = (
  attributes: MetricData['points'][number]['attributes'],
  value: MetricData['points'][number]['value'],
) => ({
  attributes,
  startNs: 1,
  timeNs: 2,
  value,
});

describe('Prometheus output', () => {
  test('label names lose `:`', () => {
    const text = renderPrometheus([
      { name: 'g', type: 'gauge', points: [point({ 'a:b': 'x' }, 1)] },
    ]);

    expect(text).toContain('g{a_b="x"} 1');
  });

  test('metric names that sanitize alike are written once', () => {
    const text = renderPrometheus([
      { name: 'a.b', type: 'gauge', points: [point({}, 1)] },
      { name: 'a_b', type: 'gauge', points: [point({}, 2)] },
    ]);

    expect(text.match(/# TYPE a_b /g)).toHaveLength(1);
    expect(text).toContain('a_b 1');
    expect(text).not.toContain('a_b 2');
  });

  test("a histogram's `le` attribute is left out, not written twice", () => {
    const text = renderPrometheus([
      {
        name: 'h',
        type: 'histogram',
        bounds: [1],
        points: [
          point(
            { le: 'mine', route: '/a' },
            { count: 1, sum: 0.5, min: 0.5, max: 0.5, buckets: [1, 0] },
          ),
        ],
      },
    ]);

    expect(text).toContain('h_bucket{route="/a",le="1"} 1');
    expect(text).not.toContain('mine');

    for (const line of text.split('\n').filter((l) => l.includes('{')))
      expect(line.match(/\ble=/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
