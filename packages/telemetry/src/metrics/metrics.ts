import type { Instrumentation, MetricSource } from '@bunavel/core/internal';
import type {
  HistogramOptions,
  InstrumentOptions,
  MetricData,
} from '../interfaces/metric-data.interface';
import {
  type AnyInstrument,
  Counter,
  DEFAULT_BOUNDARIES,
  Gauge,
  Histogram,
  SECONDS_BOUNDARIES,
  UpDownCounter,
} from './instruments';

/** What an observable gauge reports: one value, or one per attribute set. */
type Callback = () =>
  number | Array<{ value: number; attributes?: Record<string, string | number | boolean> }>;

/**
 * An app's metric instruments. Injectable (`inject(Metrics)`) when TelemetryModule has
 * metrics on; asking twice for a name returns the same instrument.
 *
 *   private readonly orders = inject(Metrics).counter('orders.placed', { description: 'Orders placed' });
 *   this.orders.add(1, { region: 'eu' });
 */
export class Metrics {
  private readonly instruments = new Map<string, AnyInstrument>();
  private readonly observables = new Map<
    string,
    { options: InstrumentOptions; callback: Callback }
  >();

  /** @internal Where packages report gauges at collection (health checks): the app's. */
  sources: Instrumentation | undefined;

  constructor(
    /** Series per instrument before new ones go to the overflow series. */
    private readonly cardinalityLimit = 2000,
  ) {}

  private get<T extends AnyInstrument>(
    name: string,
    kind: new (...a: never[]) => T,
    make: () => T,
  ): T {
    const existing = this.instruments.get(name);

    if (existing) {
      if (!(existing instanceof kind))
        throw new Error(`Metric "${name}" already exists as a ${existing.constructor.name}`);

      return existing;
    }

    const created = make();

    this.instruments.set(name, created);

    return created;
  }

  counter(name: string, options: InstrumentOptions = {}): Counter {
    return this.get(
      name,
      Counter,
      () => new Counter(name, options.description, options.unit, this.cardinalityLimit),
    );
  }

  upDownCounter(name: string, options: InstrumentOptions = {}): UpDownCounter {
    return this.get(
      name,
      UpDownCounter,
      () => new UpDownCounter(name, options.description, options.unit, this.cardinalityLimit),
    );
  }

  gauge(name: string, options: InstrumentOptions = {}): Gauge {
    return this.get(
      name,
      Gauge,
      () => new Gauge(name, options.description, options.unit, this.cardinalityLimit),
    );
  }

  histogram(name: string, options: HistogramOptions = {}): Histogram {
    const bounds =
      options.boundaries ?? (options.unit === 's' ? SECONDS_BOUNDARIES : DEFAULT_BOUNDARIES);

    return this.get(
      name,
      Histogram,
      () => new Histogram(name, options.description, options.unit, this.cardinalityLimit, bounds),
    );
  }

  /** A gauge read when metrics are collected: one value, or one per attribute set. */
  observableGauge(name: string, callback: Callback, options: InstrumentOptions = {}): void {
    this.observables.set(name, { options, callback });
  }

  /** Every instrument's current state, observable gauges and package sources read now. */
  async collect(): Promise<MetricData[]> {
    const out: MetricData[] = [];

    for (const i of this.instruments.values()) {
      const data = i.collect();

      if (data.points.length > 0) out.push(data);
    }

    const now = Bun.nanoseconds();

    for (const [name, { options, callback }] of this.observables) {
      let values: ReturnType<Callback>;

      try {
        values = callback();
      } catch {
        continue;
      }

      const list: unknown[] = Array.isArray(values) ? values : [{ value: values }];
      const points = gaugePoints(list, now);

      if (points.length > 0)
        out.push({
          name,
          description: options.description,
          unit: options.unit,
          type: 'gauge',
          points,
        });
    }

    if (this.sources) out.push(...(await readSources(this.sources.metricSources, now)));

    return out;
  }
}

/** Package gauges (MetricSource), merged by name; a failing source is skipped. */
async function readSources(sources: ReadonlySet<MetricSource>, now: number): Promise<MetricData[]> {
  const byName = new Map<string, MetricData>();

  for (const source of sources) {
    let points;

    try {
      points = await source();
    } catch {
      continue;
    }

    for (const p of Array.isArray(points) ? points : []) {
      // A point without a name or a finite number is skipped: one bad source can't break
      // every export and scrape.
      if (!p || typeof p.name !== 'string' || !isFiniteNumber(p.value)) continue;

      let m = byName.get(p.name);

      if (!m)
        byName.set(
          p.name,
          (m = {
            name: p.name,
            description: p.description,
            unit: p.unit,
            type: 'gauge',
            points: [],
          }),
        );

      m.points.push({
        attributes: validAttributes(p.attributes),
        startNs: now,
        timeNs: now,
        value: p.value,
      });
    }
  }

  return [...byName.values()];
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * An observable gauge's points: those with a finite number as their value (undefined, null,
 * a BigInt, NaN or a malformed entry is dropped), their attributes kept to strings, numbers
 * and booleans.
 */
function gaugePoints(list: readonly unknown[], now: number): MetricData['points'] {
  const points: MetricData['points'] = [];

  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue;

    const { value, attributes } = entry as { value?: unknown; attributes?: unknown };

    if (!isFiniteNumber(value)) continue;

    points.push({ attributes: validAttributes(attributes), startNs: now, timeNs: now, value });
  }

  return points;
}

/** Attributes kept to strings, numbers and booleans (a BigInt as text); the rest left out. */
function validAttributes(input: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};

  if (typeof input !== 'object' || input === null) return out;

  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'bigint') out[k] = v.toString();
  }

  return out;
}
