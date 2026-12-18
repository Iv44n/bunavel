import type { AfterQueryEvent, BeforeQueryEvent, DataSourceOptions } from 'typeorm';
import {
  type Attributes,
  type CallEnd,
  currentObservedCall,
  Instrumentation,
  type ObservedCall,
} from '@bunavel/core/internal';
import { typeormSpanTarget } from './span-target';
import { typeorm } from './peers';

/** How one data source's queries are traced. */
interface Tracing {
  source: () => Instrumentation | undefined;
  system: string;
  attributes: Attributes;
}

/** Keyed by the options a data source was built with (its `options`). */
const configs = new WeakMap<object, Tracing>();

/** A call begun on a `beforeQuery`, waiting for its `afterQuery`. */
interface Pending {
  /** None for a query a tracer declined (outside a traced call): held so its afterQuery
   * can't end a traced query with the same text. */
  call: ObservedCall | undefined;
  statement: string;
  /** performance.now() when it began. */
  at: number;
}

/** Calls started per query runner, oldest first: a runner can run queries concurrently. */
const started = new WeakMap<object, Pending[]>();

/**
 * How long a call may wait for its `afterQuery`. One that never got it (a driver path that
 * skips the event) is dropped past this when the same statement starts again, so that
 * query's `afterQuery` can't end it. Calls for other statements are left alone: a long query
 * still ends when it finishes.
 */
export const STALE_QUERY_MS = 10 * 60_000;

/**
 * The most calls a runner holds waiting for their `afterQuery`; past it the oldest is dropped,
 * so calls that never got one (each for a different statement) can't pile up.
 */
export const MAX_PENDING_QUERIES = 1024;

/**
 * Ends calls whose `afterQuery` will never be paired with them: failed, `error.type` `_OTHER`
 * (how the query really ended is unknown), so no span is left open.
 */
function abandon(dropped: Pending[]): void {
  for (const p of dropped) p.call?.end({ failed: true });
}

/** Drops the runner's calls for `statement` older than STALE_QUERY_MS, then any past the cap. */
function prune(list: Pending[], statement: string, now: number): void {
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i]!;

    if (p.statement === statement && now - p.at > STALE_QUERY_MS) abandon(list.splice(i, 1));
  }

  if (list.length >= MAX_PENDING_QUERIES)
    abandon(list.splice(0, list.length - MAX_PENDING_QUERIES + 1));
}

/** The database's own code for an error: SQLSTATE on Postgres, the error number elsewhere. */
function errorEnd(error: unknown, system: string): CallEnd {
  const e = error as { code?: unknown; errno?: unknown } | null;
  const raw =
    system === 'postgresql' || system === 'cockroachdb'
      ? e?.code
      : (e?.errno ?? (typeof e?.code === 'number' ? e.code : undefined));
  const code = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : undefined;

  return code === undefined
    ? { error }
    : { error, attributes: { 'db.response.status_code': code } };
}

/** The tracing of the event's data source: as registered, else read from its options now. */
function tracingOf(event: BeforeQueryEvent): Tracing {
  const options = event.dataSource.options;
  let t = configs.get(options);

  if (!t) {
    // Options replaced after the module built them (setOptions()): the app of the call.
    const target = typeormSpanTarget(options);

    t = {
      ...target,
      source: () => currentObservedCall()?.instrumentation ?? Instrumentation.latest,
    };
    configs.set(options, t);
  }

  return t;
}

/** Whether the runner can run no more queries: its calls left over can never end. */
function released(runner: object): boolean {
  if (!(runner as { isReleased?: boolean }).isReleased) return false;

  const left = started.get(runner);

  started.delete(runner);

  if (left) abandon(left);

  return true;
}

/**
 * Makes each query of a data source an observed `db` call, from its `beforeQuery` to its
 * `afterQuery` event: a CLIENT span under a TelemetryModule tracer, with the query's text
 * (sanitized by the tracer) and never its parameters. Without a tracer each event costs one
 * check. One class for every data source (see traceQueries()).
 */
class BunavelQuerySpans {
  beforeQuery(event: BeforeQueryEvent): void {
    const t = tracingOf(event);
    const instrumentation = t.source();

    // No tracer at all: nothing to start, nothing to pair.
    if (!instrumentation?.wants('db')) return;

    const runner = event.queryRunner as object;

    if (released(runner)) return;

    const call = instrumentation.accepts('db')
      ? instrumentation.begin({
          kind: 'client',
          op: 'db',
          name: t.system,
          attributes: { ...t.attributes },
          statement: event.query,
        })
      : undefined;
    const now = performance.now();
    const list = started.get(runner);
    const pending: Pending = { call, statement: event.query, at: now };

    if (list) {
      prune(list, event.query, now);
      list.push(pending);
    } else started.set(runner, [pending]);
  }

  afterQuery(event: AfterQueryEvent): void {
    const runner = event.queryRunner as object;
    const list = started.get(runner);

    if (!list?.length) return;

    // The oldest call for this statement: a query that ran past STALE_QUERY_MS still ends.
    const i = list.findIndex((p) => p.statement === event.query);
    const [pending] = i === -1 ? [] : list.splice(i, 1);

    if (list.length === 0) started.delete(runner);

    // Not a query it started (one begun before a tracer was there): nothing to end.
    if (!pending) return;

    pending!.call?.end(event.success ? {} : errorEnd(event.error, tracingOf(event).system));
  }
}

typeorm.EventSubscriber()(BunavelQuerySpans);

/**
 * Registers `options` (the object the data source is built with) for query spans and returns
 * the subscriber class to add to its `subscribers`. `source` is the app whose tracer gets the
 * spans.
 */
export function traceQueries(
  options: DataSourceOptions,
  source: () => Instrumentation | undefined,
): new () => object {
  configs.set(options, { ...typeormSpanTarget(options), source });

  return BunavelQuerySpans;
}
