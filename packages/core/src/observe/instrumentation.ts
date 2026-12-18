import type {
  CallObserver,
  FrameworkLoggerFactory,
  MetricSource,
} from '../interfaces/call-observer.interface';
import type { CallEnd, CallOp, CallStart } from '../interfaces/observed-call.interface';
import { isThenable } from '../utils/is-thenable';
import { currentObservedCall, ObservedCall } from './observed-call';

let reported = false;

/** An observer threw: said once per process, never thrown into the call. */
function report(error: unknown): void {
  if (reported) return;

  reported = true;

  try {
    console.error('[bunavel] a call observer failed (reported once):', error);
  } catch {}
}

/**
 * One app's observability hooks (`moduleRef.container.instrumentation`): the observers its
 * LoggerModule and TelemetryModule add, and the logger its packages default to. With no
 * observer, `begin()` returns undefined after one property read: packages pay nothing.
 */
export class Instrumentation {
  /** The most recently activated app's: spans started outside any call fall back to it. */
  static latest: Instrumentation | undefined;

  private observers: readonly CallObserver[] = [];
  /** The operations some observer watches; undefined: one watches all (see wants()). */
  private watched: ReadonlySet<CallOp> | undefined;
  /** Whether any observer watches calls. Read on every call: keep it a plain field. */
  active = false;
  /** Whether any observer needs calls' start and duration (two clock reads per call). */
  timed = false;
  /** Where the app's packages log by default; console when unset. */
  logger: FrameworkLoggerFactory | undefined;
  /** Gauges packages report when metrics are collected (health checks' status). */
  readonly metricSources = new Set<MetricSource>();

  /** Adds an observer; the returned function removes it. */
  observe(observer: CallObserver): () => void {
    this.observers = [...this.observers, observer];
    this.active = true;
    this.changed();
    Instrumentation.latest = this;

    return () => {
      this.observers = this.observers.filter((o) => o !== observer);
      this.active = this.observers.length > 0;
      this.changed();

      if (!this.active && Instrumentation.latest === this) Instrumentation.latest = undefined;
    };
  }

  private changed(): void {
    this.timed = this.observers.some((o) => o.timed !== false);

    if (this.observers.some((o) => o.ops === undefined)) {
      this.watched = undefined;

      return;
    }

    const ops = new Set<CallOp>();

    for (const o of this.observers) for (const op of o.ops!) ops.add(op);

    this.watched = ops;
  }

  /**
   * Whether some observer watches `op` calls. Packages that would make many small calls
   * (database queries, Redis commands) ask first, and skip the call when none does.
   */
  wants(op: CallOp): boolean {
    return this.active && (this.watched === undefined || this.watched.has(op));
  }

  /**
   * Whether a call of `op` starting now, under the current call, would be acted on: some
   * observer watches `op` and doesn't decline it (see CallObserver.accepts(): a tracer
   * declines a query outside any traced call or under a sampled-out one). Packages ask it
   * just before building a call (its statement, its ObservedCall), so a declined one costs
   * that check only.
   */
  accepts(op: CallOp): boolean {
    if (!this.wants(op)) return false;

    const parent = currentObservedCall();

    for (const o of this.observers) {
      if (o.ops !== undefined && !o.ops.has(op)) continue;

      try {
        if (o.accepts?.(op, parent) ?? true) return true;
      } catch (error) {
        // A throwing observer never fails the call: it just gets none.
        report(error);
      }
    }

    return false;
  }

  /**
   * Starts observing a call, child of the current one (unless `start.root`). Undefined when
   * nothing observes: callers then run the call as is.
   */
  begin(start: CallStart): ObservedCall | undefined {
    if (!this.active) return undefined;

    const call = new ObservedCall(this, start, start.root ? undefined : currentObservedCall());

    for (const o of this.observers) {
      // An observer sees only the calls it watches (start, end; inject reads any call).
      if (o.ops !== undefined && !o.ops.has(call.op)) continue;

      try {
        o.start?.(call);
      } catch (error) {
        report(error);
      }
    }

    return call;
  }

  /** @internal ObservedCall.end(). */
  finish(call: ObservedCall, result: CallEnd): void {
    if (call.ended) return;

    call.ended = true;
    call.durationNs = this.timed ? Bun.nanoseconds() - call.startNs : 0;

    if (result.error !== undefined) call.fail(result.error);

    const list = this.observers;

    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i]!;

      if (o.ops !== undefined && !o.ops.has(call.op)) continue;

      try {
        o.end?.(call, result);
      } catch (error) {
        report(error);
      }
    }
  }

  /** Writes the current call's context (trace, request id) into an outgoing carrier. */
  inject(set: (key: string, value: string) => void, call = currentObservedCall()): void {
    if (!call || !this.active) return;

    for (const o of this.observers) {
      try {
        o.inject?.(call, set);
      } catch (error) {
        report(error);
      }
    }
  }
}

/**
 * Runs `fn` as an observed call when `instrumentation` is active, ending it when `fn`
 * returns or settles: `endOf` turns a result into the call's end (a status), an error ends
 * it failed. `start` is only called when observed, so building it costs nothing otherwise.
 */
export function observe<R>(
  instrumentation: Instrumentation | undefined,
  start: () => CallStart,
  fn: () => R,
  endOf?: (result: Awaited<R>) => CallEnd,
  /** An error that isn't a failure (control flow): the end to give the call instead. */
  endOfError?: (error: unknown) => CallEnd | undefined,
): R {
  const failed = (error: unknown): CallEnd => endOfError?.(error) ?? { error };

  if (!instrumentation?.active) return fn();

  const call = instrumentation.begin(start());

  if (!call) return fn();

  let out: R;

  try {
    out = call.run(fn);
  } catch (error) {
    call.end(failed(error));
    throw error;
  }

  if (isThenable(out)) {
    // A lazy thenable (a query builder, a Bun.sql query, which subclasses Promise) runs once
    // something calls then(): called here, in the call, once; the promise is what the caller
    // gets, so the work isn't started twice. Only a plain Promise is already running.
    const thenable = out as PromiseLike<Awaited<R>>;
    const settled: Promise<Awaited<R>> =
      Object.getPrototypeOf(out) === Promise.prototype
        ? (thenable as Promise<Awaited<R>>)
        : call.run(() => new Promise((resolve, reject) => thenable.then(resolve, reject)));

    return settled.then(
      (value: Awaited<R>) => {
        call.end(endOf ? endOf(value) : {});

        return value;
      },
      (error: unknown) => {
        call.end(failed(error));
        throw error;
      },
    ) as R;
  }

  call.end(endOf ? endOf(out as Awaited<R>) : {});

  return out;
}
