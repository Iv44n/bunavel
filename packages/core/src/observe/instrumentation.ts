import type {
  CallObserver,
  FrameworkLoggerFactory,
  MetricSource,
} from '../interfaces/call-observer.interface';
import type { CallEnd, CallStart } from '../interfaces/observed-call.interface';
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
    this.timed = this.observers.some((o) => o.timed !== false);
    Instrumentation.latest = this;

    return () => {
      this.observers = this.observers.filter((o) => o !== observer);
      this.active = this.observers.length > 0;
      this.timed = this.observers.some((o) => o.timed !== false);

      if (!this.active && Instrumentation.latest === this) Instrumentation.latest = undefined;
    };
  }

  /**
   * Starts observing a call, child of the current one (unless `start.root`). Undefined when
   * nothing observes: callers then run the call as is.
   */
  begin(start: CallStart): ObservedCall | undefined {
    if (!this.active) return undefined;

    const call = new ObservedCall(this, start, start.root ? undefined : currentObservedCall());

    for (const o of this.observers) {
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
      try {
        list[i]!.end?.(call, result);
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
    // A lazy thenable (a query builder) runs once something calls then(): resolved here, in
    // the call, once; the promise is what the caller gets, so the work isn't started twice.
    const settled: Promise<Awaited<R>> =
      out instanceof Promise ? out : call.run(() => Promise.resolve(out) as Promise<Awaited<R>>);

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

/** Whether `value` is a promise or anything else with a then() method. */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
