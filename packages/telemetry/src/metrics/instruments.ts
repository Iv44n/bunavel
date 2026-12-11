import { toUnixNano } from '../export/otlp-json';
import type {
  HistogramValue,
  MetricAttributes,
  MetricData,
  MetricPointData,
} from '../interfaces/metric-data.interface';

/** OpenTelemetry's default explicit bucket boundaries. */
export const DEFAULT_BOUNDARIES = [
  0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000,
];
/** OpenTelemetry's advice for durations in seconds (`http.server.request.duration`). */
export const SECONDS_BOUNDARIES = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
];

const OVERFLOW = 'otel.metric.overflow';

/** One series of an instrument (see bind()). */
export interface Series<V> {
  attributes: Record<string, string | number | boolean>;
  startNs: number;
  /** startNs as epoch nanoseconds, converted once (see MetricPointData.startUnixNano). */
  startUnixNano: string;
  value: V;
}

/**
 * The series of one instrument, keyed by its attributes: names (JSON-quoted, so no name can
 * pass for another) in sorted order, each with its value (strings quoted, so `'1'` and `1`
 * are two series), the sorted order of each attribute shape worked out once. Past `limit`
 * series new ones go to a single overflow series (OpenTelemetry's cardinality limit), so a
 * runaway attribute can't grow memory.
 */
abstract class Instrument<V> {
  protected readonly series = new Map<string, Series<V>>();
  /** Series refused by the cardinality limit (recorded into the overflow series). */
  overflowed = 0;

  constructor(
    readonly name: string,
    readonly description: string | undefined,
    readonly unit: string | undefined,
    private readonly limit: number,
  ) {}

  protected abstract initial(): V;

  /**
   * The series of `attributes`, to record into again without building its key (callers
   * that see the same attribute sets on every call cache it). Counts toward the limit.
   */
  bind(attributes: MetricAttributes | undefined): Series<V> {
    return this.at(attributes);
  }

  protected at(attributes: MetricAttributes | undefined): Series<V> {
    // Keyed in sorted key order, so { a, b } and { b, a } are one series; the sorted order
    // of each attribute shape is worked out once.
    let key = '';

    if (attributes) {
      for (const k of sortedKeys(attributes)) {
        const v = metricValue(attributes[k]);

        if (v !== undefined)
          key += `${JSON.stringify(k)}:${typeof v === 'string' ? JSON.stringify(v) : String(v)},`;
      }
    }

    let s = this.series.get(key);

    if (s) return s;

    if (this.series.size >= this.limit) {
      this.overflowed++;
      key = OVERFLOW;
      s = this.series.get(key);

      if (s) return s;

      attributes = { [OVERFLOW]: true };
    }

    const clean: Record<string, string | number | boolean> = {};

    if (attributes)
      for (const k of sortedKeys(attributes)) {
        // What a metric attribute can't be (null, an object) is left out, as in the key.
        const v = metricValue(attributes[k]);

        if (v !== undefined) clean[k] = v;
      }

    const startNs = Bun.nanoseconds();

    s = { attributes: clean, startNs, startUnixNano: toUnixNano(startNs), value: this.initial() };
    this.series.set(key, s);

    return s;
  }

  protected points(read: (v: V) => MetricPointData['value']): MetricPointData[] {
    const now = Bun.nanoseconds();

    return [...this.series.values()].map((s) => ({
      attributes: s.attributes,
      startNs: s.startNs,
      startUnixNano: s.startUnixNano,
      timeNs: now,
      value: read(s.value),
    }));
  }

  abstract collect(): MetricData;
}

/** A value that only goes up (requests served, bytes sent). */
export class Counter extends Instrument<{ n: number }> {
  protected initial() {
    return { n: 0 };
  }
  add(value: number, attributes?: MetricAttributes): void {
    if (!(value >= 0)) return; // negative or NaN: not a counter's

    this.at(attributes).value.n += value;
  }
  collect(): MetricData {
    return {
      name: this.name,
      description: this.description,
      unit: this.unit,
      type: 'sum',
      monotonic: true,
      points: this.points((v) => v.n),
    };
  }
}

/** A value that goes up and down (requests in flight, queue depth). */
export class UpDownCounter extends Instrument<{ n: number }> {
  protected initial() {
    return { n: 0 };
  }
  add(value: number, attributes?: MetricAttributes): void {
    if (Number.isFinite(value)) this.at(attributes).value.n += value;
  }

  /** add() into a bound series. */
  addTo(series: Series<{ n: number }>, value: number): void {
    series.value.n += value;
  }
  collect(): MetricData {
    return {
      name: this.name,
      description: this.description,
      unit: this.unit,
      type: 'sum',
      monotonic: false,
      points: this.points((v) => v.n),
    };
  }
}

/** The last value recorded (a temperature, a pool size). */
export class Gauge extends Instrument<{ n: number }> {
  protected initial() {
    return { n: 0 };
  }
  record(value: number, attributes?: MetricAttributes): void {
    if (Number.isFinite(value)) this.at(attributes).value.n = value;
  }
  collect(): MetricData {
    return {
      name: this.name,
      description: this.description,
      unit: this.unit,
      type: 'gauge',
      points: this.points((v) => v.n),
    };
  }
}

/** A distribution in explicit buckets, with count, sum, min and max (durations, sizes). */
export class Histogram extends Instrument<HistogramValue> {
  constructor(
    name: string,
    description: string | undefined,
    unit: string | undefined,
    limit: number,
    readonly bounds: readonly number[],
  ) {
    super(name, description, unit, limit);
  }
  protected initial(): HistogramValue {
    return {
      count: 0,
      sum: 0,
      min: Infinity,
      max: -Infinity,
      buckets: Array.from({ length: this.bounds.length + 1 }, () => 0),
    };
  }
  record(value: number, attributes?: MetricAttributes): void {
    if (Number.isFinite(value)) this.recordTo(this.at(attributes), value);
  }

  /** record() into a bound series. */
  recordTo(series: Series<HistogramValue>, value: number): void {
    const h = series.value;

    h.count++;
    h.sum += value;

    if (value < h.min) h.min = value;

    if (value > h.max) h.max = value;

    // Buckets are (bound[i-1], bound[i]]: a linear scan, as there are ~15 of them.
    const b = this.bounds;
    let i = 0;

    while (i < b.length && value > b[i]!) i++;

    h.buckets[i]!++;
  }
  collect(): MetricData {
    return {
      name: this.name,
      description: this.description,
      unit: this.unit,
      type: 'histogram',
      bounds: this.bounds,
      points: this.points((v) => ({ ...v, buckets: [...v.buckets] })),
    };
  }
}

export type AnyInstrument = Counter | UpDownCounter | Gauge | Histogram;

/** Each attribute shape's keys, sorted (shapes are few: callers reuse their attribute sets). */
const shapes = new Map<string, string[]>();

function sortedKeys(attributes: MetricAttributes): string[] {
  let shape = '';

  for (const k in attributes) shape += `${JSON.stringify(k)},`;

  let keys = shapes.get(shape);

  if (!keys) {
    keys = Object.keys(attributes).sort();

    if (shapes.size < 10_000) shapes.set(shape, keys);
  }

  return keys;
}

/** A metric attribute value: a string, number or boolean (a BigInt as text); else undefined. */
function metricValue(value: unknown): string | number | boolean | undefined {
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    default:
      return undefined;
  }
}
