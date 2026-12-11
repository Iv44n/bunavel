import {
  CallAttempt,
  currentCall,
  holderOf,
  ownerOf,
  runInCall,
  takeHandlerMark,
  type AbortableCall,
} from '@bunavel/core/internal';
import { Context } from '@bunavel/http';
import { WsContext } from '@bunavel/http/ws';
import { invoke } from '../attempt-context';
import { TimeoutError, toHttpException } from '../errors';
import type { AttemptContext } from '../interfaces/attempt-context.interface';
import type { Site } from '../interfaces/site.interface';
import { SAFE_METHODS } from '../resilience.constants';
import type { FallbackFn } from '../resilience.types';
import { runStages } from '../stages/retry.stage';
import { ON_TIMEOUT, type TimedAttempt } from '../stages/timeout.stage';
import { hasStages } from '../utils/has-stages';
import { shouldFallBack } from '../utils/should-fall-back';
import { serviceFor } from './site.registry';
import { buildSite, classFor, resolveSite } from './site.resolver';

// ------------------------------------------------------------- nested calls

/*
 * An override that calls `super.method()` enters a second wrapper for the same key. Both
 * resolve the same class-level layer, so a class @Retry would multiply (3 x 3 runs) and a
 * class breaker would record each call twice. Calls through a layered wrapper are tracked on
 * a stack while the method runs synchronously, so a super call made before the override's
 * first await (`return super.x(ctx)`) skips the class layer. One made after an await isn't
 * seen: without AsyncLocalStorage nothing ties it to the outer call.
 */
type Entry = { self: object; key: string | symbol };
const syncStack: Entry[] = [];

function isNested(self: object, key: string | symbol): boolean {
  for (const e of syncStack) if (e.self === self && e.key === key) return true;

  return false;
}

function tracked(entry: Entry, fn: () => unknown): unknown {
  syncStack.push(entry);

  try {
    return fn();
  } finally {
    syncStack.pop();
  }
}

/** The handler read the raw body (`ctx.req.json()`), not through ctx.readBody()/formData(). */
function rawBodyConsumed(ctx: Context): boolean {
  return ctx.req.bodyUsed && !ctx.bodyCached;
}

export function call(site: Site, self: object, args: unknown[]): unknown {
  const svc = serviceFor(self);
  const ctor = classFor(site, (self as { constructor: Function }).constructor);
  let r = resolveSite(site, svc, ctor);
  const first = args[0];

  if (r.layered && syncStack.length > 0 && isNested(self, site.key)) {
    r = r.nested ??= buildSite(site, svc, ctor, true);

    // Nothing of its own: run inside the outer call's attempt.
    if (r.empty) return site.original.apply(self, args);
  }

  const method = site.original;
  // Only classes with a class-level layer track calls (see isNested).
  const entry: Entry | undefined = r.layered ? { self, key: site.key } : undefined;
  const apply = (a: unknown[]) =>
    entry ? tracked(entry, () => method.apply(self, a)) : method.apply(self, a);

  let retry: boolean;
  let parent: AbortSignal | undefined;
  let signalAt = -1;

  if (r.kind === 'http' && first instanceof Context) {
    parent = first.signal;
    retry = r.idempotent || SAFE_METHODS.has(first.req.method);
  } else if (r.kind === 'ws') {
    retry = r.retryFromDecorator;

    // The connection closing stops retries and waits, as a client leaving does on HTTP.
    if (first instanceof WsContext) parent = first.signal;
  } else if (r.kind === 'queue') {
    retry = r.retryFromDecorator;

    if (args[2] instanceof AbortSignal) signalAt = 2;
  } else {
    retry = true;

    if (args.length > 0 && args[args.length - 1] instanceof AbortSignal) signalAt = args.length - 1;
  }

  if (signalAt !== -1) parent = args[signalAt] as AbortSignal;

  const stages = retry ? r.withRetry : r.withoutRetry;
  // The pipeline called this as its call's handler (not a service method handed ctx). Only a
  // site with a timeout takes the mark: one without (an override's @Retry around a super call)
  // leaves it to the site that has one.
  const handlerCall = stages.timeoutMs !== undefined ? takeHandlerMark(self, site.key) : undefined;

  if (r.empty || (!r.fallback && !hasStages(stages))) {
    // Nothing to apply (e.g. @Timeout(false) under a class-level @Timeout, or a POST route's
    // skipped @Retry): call it as is, still as attempt 1 with the caller's signal.
    return invoke(() => apply(args), {
      signal: parent ?? NEVER,
      attempt: 1,
      source: r.source,
    });
  }

  // A checkpoint: a call (request, message) aborted before this one stops here.
  const caller = currentCall();

  if (caller?.aborted) {
    try {
      caller.throwIfAborted();
    } catch (reason) {
      return Promise.reject(reason);
    }
  }

  const attemptOf = (attempt: AttemptContext) => {
    if (signalAt === -1 || attempt.signal === parent) return apply(args);

    // The caller's signal slot gets the attempt's signal (it follows the caller's too).
    const copy = args.slice();

    copy[signalAt] = attempt.signal;

    return apply(copy);
  };

  // The handler under a @Timeout: its attempts still running when the call is answered (a
  // timed-out one, under a retry that succeeded or a fallback) are held (see below).
  const running = handlerCall ? new Set<Promise<unknown>>() : undefined;
  const attempts: AttemptContext[] | undefined = handlerCall ? [] : undefined;
  // The handler's invocation is an attempt of its own (as next({ signal }) makes one): its
  // timeout aborts that, not the call, so interceptors' after-steps, filters and a retrying
  // next() run in a live call. Entered only in a call: run outside one (a non-cancellable
  // transaction), nothing in there answers to it.
  const invocation = handlerCall && handlerAttempt(handlerCall);
  const enter = invocation !== undefined && caller !== undefined;
  const run = running
    ? (attempt: AttemptContext) => {
        attempts!.push(attempt);
        const result = enter
          ? runInCall(attemptUnder(invocation, attempt), () => attemptOf(attempt))
          : attemptOf(attempt);

        if (!isThenable(result)) return result;

        // Once, so a thenable that runs on then() (a query builder) runs once.
        const promise = Promise.resolve(result);

        running.add(promise);
        const settle = () => void running.delete(promise);

        promise.then(settle, settle);

        return promise;
      }
    : attemptOf;

  // A retried route handler must read the body through ctx.readBody()/formData() (cached);
  // one that read ctx.req itself would fail with "Body already used", so keep its own error.
  // Only the handler's own read counts: a guard may have read ctx.req before (a webhook
  // signature check), and the handler doesn't need the body again.
  const canRetry =
    stages.retry && r.kind === 'http' && first instanceof Context && !rawBodyConsumed(first)
      ? () => {
          if (!rawBodyConsumed(first)) return true;

          if (!site.warnedBody) {
            site.warnedBody = true;
            svc.options.logger?.warn(
              `${r.source} read the request body from ctx.req, so it can't be retried: ` +
                'read it with ctx.readBody() or ctx.formData()',
            );
          }

          return false;
        }
      : undefined;
  let out = runStages(stages, svc.hooks, run, parent, r.source, canRetry);
  const fallback = r.fallback;

  if (fallback) {
    out = out.catch((error: unknown) => {
      if (!shouldFallBack(error, fallback.handleIf, parent)) throw error;

      svc.hooks.emit({ type: 'fallback', policy: stages.label, source: r.source, error });
      const fn =
        typeof fallback.target === 'function'
          ? fallback.target
          : ((self as Record<string | symbol, unknown>)[fallback.target] as FallbackFn);

      return Reflect.apply(fn, self, [error, ...args]);
    });
  }

  // The call's handler: its own @Timeout giving up (with no fallback answering instead)
  // aborts its invocation, so ctx.signal in there aborts and the work it left running stops
  // at its next checkpoint. A TimeoutError from elsewhere (a service's) doesn't.
  if (running) {
    const target = handlerCall!;

    // The call stays open (its RequestScope, the in-flight count) until those attempts settle.
    const holdRunning = () => {
      for (const attempt of running) holderOf(target).hold(attempt);
    };

    // The timeout stage aborts the attempt's signal with the TimeoutError it raises.
    const isOwnTimeout = (error: unknown) =>
      error instanceof TimeoutError &&
      attempts!.some((a) => a.signal.aborted && a.signal.reason === error);

    out = out.then(
      (value) => {
        holdRunning();

        return value;
      },
      (error: unknown) => {
        if (isOwnTimeout(error)) invocation!.abort.abort(error);

        holdRunning();
        throw error;
      },
    );
  }

  if (r.kind === 'ws' && svc.options.mapErrors) {
    // Gateways answer HttpExceptions with an `exception` event (not a logged 500).
    out = out.catch((error: unknown) => {
      throw toHttpException(error) ?? error;
    });
  }

  return out;
}

const NEVER = new AbortController().signal;

/**
 * One retry attempt of a timed handler, under its invocation: aborted when that attempt's own
 * timeout fires, so an attempt a retry left behind stops (and its transaction doesn't commit)
 * while the next one runs.
 */
function attemptUnder(invocation: CallAttempt, attempt: AttemptContext): CallAttempt {
  const own = new CallAttempt(invocation.owner, invocation.abort);

  // Told by the timeout itself: the attempt's signal (an AbortController) isn't built for it.
  (attempt as TimedAttempt)[ON_TIMEOUT] = (error) => own.abort.abort(error);

  return own;
}

/** The attempt a timed handler runs in, under the call (or attempt) it is the handler of. */
function handlerAttempt(handlerCall: AbortableCall): CallAttempt {
  const owner = ownerOf(handlerCall);

  owner._callAbort().attempts = true;

  return new CallAttempt(owner, handlerCall._callAbort());
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === 'object' || typeof value === 'function') &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';
