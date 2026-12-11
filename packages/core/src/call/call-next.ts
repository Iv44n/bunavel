import type { AbortableCall } from '../interfaces/call-scope.interface';
import type { InterceptorNext } from '../interfaces/next-options.interface';
import { abortFor, CallAttempt, holderOf } from './call-attempt';
import { runInCall } from './call-scope';

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === 'object' || typeof value === 'function') &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';

/**
 * What a late rejection after an abort can be without being worth a log line: an abort
 * reason (the call's, this next()'s, the attempt's, the client's), an AbortError or
 * TimeoutError, or an error caused by one of those.
 */
function isAbortOf(
  error: unknown,
  ctx: AbortableCall,
  signal: AbortSignal | undefined,
  attempt: CallAttempt | undefined,
): boolean {
  const reasons = [ctx._callAbort().reason, signal?.reason, ctx._baseSignal?.reason];

  if (attempt) reasons.push(attempt.abort.reason);

  const isReason = (e: unknown) => e !== undefined && reasons.includes(e);

  if (isReason(error)) return true;

  if (
    error instanceof DOMException &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  )
    return true;

  return error instanceof Error && isReason(error.cause);
}

/**
 * @internal An interceptor's `next()`: runs the rest of the chain (`inner`).
 *
 * With `{ signal }`, the rest of the chain runs as an attempt of its own (see CallAttempt):
 * when the signal aborts, the attempt's signal (`ctx.signal`, `currentCall()` in there)
 * aborts and this next() rejects at once with its reason, while the call carries on: code
 * after a catch, and a later next(), aren't refused. With `watchBase` (the outermost
 * interceptor's, under @CancelOnDisconnect()), it also rejects at once when the call's base
 * signal aborts (the client went away), and that aborts the whole call; otherwise nothing
 * listens to the base while the chain runs. Everything inside carries on in the background
 * until its next checkpoint, and the call stays open (its RequestScope, the in-flight count)
 * until it settles, within a cap (see waitHeld): its value is dropped, and an error other than the abort goes to
 * `onLate` (logged). Without a signal, and with an `inner` that finishes synchronously,
 * nothing is listened to.
 */
export function nextOf<C extends AbortableCall>(
  ctx: C,
  inner: (ctx: C) => unknown,
  watchBase: boolean,
  onLate: (error: unknown, ctx: C) => void,
): InterceptorNext {
  return (options) => {
    const signal = options?.signal;

    // Aborted already: nothing starts, and the call isn't aborted. Its reason is recorded, so
    // the error handlers answer it as an abort (503), not as a bug.
    if (signal?.aborted) {
      ctx._callAbort().attemptAborted(signal.reason);

      return Promise.reject(signal.reason);
    }

    let attempt: CallAttempt | undefined;
    let forward: (() => void) | undefined;

    if (signal) {
      const call = ctx._callAbort();

      call.attempts = true;
      const own = (attempt = new CallAttempt(ctx, abortFor(ctx, call)));

      // Only while this next() runs: detached once it settles (see race's cleanup).
      forward = () => own.abort.abort(signal.reason);
      signal.addEventListener('abort', forward, { once: true });
    }

    let out: unknown;

    try {
      out = attempt ? runInCall(attempt, () => inner(ctx)) : inner(ctx);
    } catch (error) {
      if (forward) signal!.removeEventListener('abort', forward);

      return Promise.reject(error);
    }

    if (!isThenable(out)) {
      if (forward) signal!.removeEventListener('abort', forward);

      return Promise.resolve(out);
    }

    // Once: a thenable that runs on then() (a query builder) runs once, raced and held alike.
    const promise = out instanceof Promise ? out : Promise.resolve(out);
    const base = watchBase ? ctx._baseSignal : undefined;

    if (!signal && !base) return promise;

    return race(ctx, promise, signal, attempt, forward, base, onLate);
  };
}

function race<C extends AbortableCall>(
  ctx: C,
  out: Promise<unknown>,
  signal: AbortSignal | undefined,
  attempt: CallAttempt | undefined,
  forward: (() => void) | undefined,
  base: AbortSignal | undefined,
  onLate: (error: unknown, ctx: C) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);

        if (forward) signal.removeEventListener('abort', forward);
      }

      base?.removeEventListener('abort', onAbort);
    };

    const stop = (from: AbortSignal) => {
      if (settled) return;

      settled = true;
      cleanup();
      const call = ctx._callAbort();

      // The client went away: the whole call is over. This next()'s signal: only the
      // attempt it started.
      if (from === base) call.abort(from.reason);
      else {
        attempt?.abort.abort(from.reason);
        call.attemptAborted(from.reason);
      }

      holderOf(ctx).hold(out);
      reject(from.reason);
    };

    const onAbort = (event: Event) => stop(event.target as AbortSignal);

    out.then(
      (value) => {
        if (settled) return;

        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(error);
        } else if (!isAbortOf(error, ctx, signal, attempt)) onLate(error, ctx);
      },
    );

    // Aborted while `inner` ran synchronously: no event will come.
    if (signal?.aborted) return stop(signal);

    if (base?.aborted) return stop(base);

    signal?.addEventListener('abort', onAbort, { once: true });
    base?.addEventListener('abort', onAbort, { once: true });
  });
}
