import { invoke } from '../attempt-context';
import { TimeoutError } from '../errors';
import type { AttemptContext } from '../interfaces/attempt-context.interface';
import type { Hooks } from '../interfaces/hooks.interface';
import type { Stages } from '../interfaces/stages.interface';
import type { Fn, Out } from '../resilience.types';

/** A signal that never aborts: the attempt signal when the caller gave none and there's no timeout. */
const NEVER = new AbortController().signal;

/** @internal Called when the attempt's timeout fires, without building its signal. */
export const ON_TIMEOUT = Symbol('bunavel.onTimeout');

/** @internal An attempt context a caller can be told of its timeout on. */
export type TimedAttempt = AttemptContext & { [ON_TIMEOUT]?: (error: TimeoutError) => void };

export function timed<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Out<T> {
  const ms = s.timeoutMs;

  if (ms === undefined) return invoke(fn, { signal: parent ?? NEVER, attempt, source });

  // The signal is built on first read: most calls finish in time and never look at it, and an
  // AbortController (plus AbortSignal.any) is most of a timeout's cost.
  let controller: AbortController | undefined;
  let signal: AbortSignal | undefined;
  const ctx: TimedAttempt = {
    get signal() {
      if (!signal) {
        controller = new AbortController();
        signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
      }

      return signal;
    },
    attempt,
    source,
  };

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new TimeoutError(ms, s.label, source);

      hooks.emit({ type: 'timeout', policy: s.label, source, timeoutMs: ms, attempt });

      // Read later (after an await), the signal is already aborted with this error.
      if (!signal) signal = AbortSignal.abort(error);
      else controller!.abort(error);

      ctx[ON_TIMEOUT]?.(error);
      reject(error);
    }, ms);
    let out: T | PromiseLike<T>;

    try {
      out = invoke(fn, ctx);
    } catch (error) {
      clearTimeout(timer);
      reject(error);

      return;
    }

    Promise.resolve(out).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
