export type MetricAttributes = Record<string, string | number | boolean | undefined>;

export interface HistogramValue {
  count: number;
  sum: number;
  min: number;
  max: number;
  /** One count per bucket: `bounds.length + 1` of them (the last is `> bounds[last]`). */
  buckets: number[];
}

export interface MetricPointData {
  attributes: Record<string, string | number | boolean>;
  /** Bun.nanoseconds() when the series started (cumulative), and when it was read. */
  startNs: number;
  timeNs: number;
  /**
   * `startNs` as OTLP's startTimeUnixNano, taken once when the series began: the same on
   * every export (a different one reads as a counter reset), whatever the clock does.
   */
  startUnixNano?: string;
  value: number | HistogramValue;
}

/** One instrument's state when collected. Cumulative, as Prometheus and OTLP's default want it. */
export interface MetricData {
  name: string;
  description?: string;
  unit?: string;
  type: 'sum' | 'gauge' | 'histogram';
  /** Sums: whether the value only goes up (a counter). */
  monotonic?: boolean;
  /** Histograms: the explicit bucket boundaries. */
  bounds?: readonly number[];
  points: MetricPointData[];
}

export interface InstrumentOptions {
  description?: string;
  unit?: string;
}

export interface HistogramOptions extends InstrumentOptions {
  /** Explicit bucket boundaries. Default: OpenTelemetry's (0 to 10 000), or seconds ones for unit `s`. */
  boundaries?: readonly number[];
}
