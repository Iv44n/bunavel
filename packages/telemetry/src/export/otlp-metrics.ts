import type {
  HistogramValue,
  MetricData,
  MetricPointData,
} from '../interfaces/metric-data.interface';
import { TELEMETRY_SCOPE } from '../telemetry.constants';
import { keyValues, toUnixNano, type KeyValue } from './otlp-json';
import { writeKeyValues, writeResource, writeScope } from './otlp-proto';
import { ProtoWriter } from './proto-writer';

/** Cumulative, OTLP's AGGREGATION_TEMPORALITY_CUMULATIVE. */
const CUMULATIVE = 2;

function jsonPoint(p: MetricPointData, origin?: number): Record<string, unknown> {
  const base = {
    attributes: keyValues(p.attributes),
    startTimeUnixNano: p.startUnixNano ?? toUnixNano(p.startNs, origin),
    timeUnixNano: toUnixNano(p.timeNs, origin),
  };

  // Past 2^53 a number isn't an exact integer (and 1e21 prints as "1e+21"): a double.
  if (typeof p.value === 'number')
    return Number.isSafeInteger(p.value)
      ? { ...base, asInt: String(p.value) }
      : { ...base, asDouble: p.value };

  const h = p.value;

  return {
    ...base,
    count: String(h.count),
    sum: h.sum,
    bucketCounts: h.buckets.map(String),
    min: h.min,
    max: h.max,
  };
}

/**
 * The OTLP/HTTP JSON body for collected metrics (`ExportMetricsServiceRequest`). `origin`: the
 * epoch offset of the thread that read the points (core's originMs(), by default this one's).
 */
export function encodeMetricsJson(
  metrics: readonly MetricData[],
  resource: KeyValue[],
  origin?: number,
): string {
  return JSON.stringify({
    resourceMetrics: [
      {
        resource: { attributes: resource },
        scopeMetrics: [
          {
            scope: TELEMETRY_SCOPE,
            metrics: metrics.map((m) => {
              const out: Record<string, unknown> = { name: m.name };

              if (m.description) out.description = m.description;

              if (m.unit) out.unit = m.unit;

              const dataPoints = validPoints(m).map((p) => {
                const point = jsonPoint(p, origin);

                if (m.type === 'histogram') point.explicitBounds = m.bounds;

                return point;
              });

              if (m.type === 'sum')
                out.sum = {
                  dataPoints,
                  aggregationTemporality: CUMULATIVE,
                  isMonotonic: m.monotonic === true,
                };
              else if (m.type === 'gauge') out.gauge = { dataPoints };
              else out.histogram = { dataPoints, aggregationTemporality: CUMULATIVE };

              return out;
            }),
          },
        ],
      },
    ],
  });
}

// Field numbers from opentelemetry-proto metrics/v1.
function protoNumberPoint(w: ProtoWriter, p: MetricPointData, origin?: number): void {
  writeKeyValues(w, 7, keyValues(p.attributes));
  w.fixed64(2, BigInt(p.startUnixNano ?? toUnixNano(p.startNs, origin)));
  w.fixed64(3, BigInt(toUnixNano(p.timeNs, origin)));
  const v = p.value as number;

  if (Number.isSafeInteger(v)) w.fixed64(6, BigInt.asUintN(64, BigInt(v)));
  else w.double(4, v);
}

function protoHistogramPoint(
  w: ProtoWriter,
  p: MetricPointData,
  bounds: readonly number[],
  origin?: number,
): void {
  const h = p.value as HistogramValue;

  writeKeyValues(w, 9, keyValues(p.attributes));
  w.fixed64(2, BigInt(p.startUnixNano ?? toUnixNano(p.startNs, origin)));
  w.fixed64(3, BigInt(toUnixNano(p.timeNs, origin)));
  w.fixed64(4, BigInt(h.count));
  w.double(5, h.sum);

  for (const c of h.buckets) w.fixed64(6, BigInt(c));

  for (const b of bounds) w.double(7, b);

  if (h.count > 0) {
    w.double(11, h.min);
    w.double(12, h.max);
  }
}

/** The OTLP/HTTP protobuf body for collected metrics (`origin`: see encodeMetricsJson). */
export function encodeMetricsProto(
  metrics: readonly MetricData[],
  resource: KeyValue[],
  origin?: number,
): Uint8Array<ArrayBuffer> {
  const w = new ProtoWriter();

  w.message(1, (rm) => {
    writeResource(rm, resource);
    rm.message(2, (sm) => {
      writeScope(sm);

      for (const m of metrics)
        sm.message(2, (mw) => {
          mw.string(1, m.name);
          mw.string(2, m.description);
          mw.string(3, m.unit);

          if (m.type === 'gauge')
            mw.message(5, (g) =>
              validPoints(m).forEach((p) => g.message(1, (d) => protoNumberPoint(d, p, origin))),
            );
          else if (m.type === 'sum')
            mw.message(7, (s) => {
              validPoints(m).forEach((p) => s.message(1, (d) => protoNumberPoint(d, p, origin)));
              s.uint(2, CUMULATIVE);

              if (m.monotonic) s.bool(3, true);
            });
          else
            mw.message(9, (h) => {
              validPoints(m).forEach((p) =>
                h.message(1, (d) => protoHistogramPoint(d, p, m.bounds ?? [], origin)),
              );
              h.uint(2, CUMULATIVE);
            });
        });
    });
  });

  return w.finish();
}

/**
 * A metric's points an encoder can write: a finite number for sums and gauges, a histogram
 * value with its bucket counts for histograms. Anything else (a source or callback that
 * slipped past collect()) is left out rather than failing the whole export or scrape.
 */
export function validPoints(m: MetricData): MetricPointData[] {
  return m.points.filter((p) => {
    const v: unknown = p?.value;

    if (m.type === 'histogram')
      return (
        typeof v === 'object' &&
        v !== null &&
        Array.isArray((v as HistogramValue).buckets) &&
        typeof (v as HistogramValue).count === 'number'
      );

    return typeof v === 'number' && Number.isFinite(v);
  });
}
