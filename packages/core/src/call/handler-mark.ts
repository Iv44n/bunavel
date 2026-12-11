import { AsyncLocalStorage } from 'node:async_hooks';
import type { AbortableCall } from '../interfaces/call-scope.interface';
import { ownerOf } from './call-attempt';
import { currentCall, runOutsideCall } from './call-scope';

/*
 * Telling a resilient method that the pipeline called it as its call's handler, as opposed
 * to a service method the handler calls with its context, whatever decorators sit outside
 * it (one that awaits before calling it included).
 *
 * The pipeline records the instance and method name it calls on the call's context, which
 * the call's AsyncLocalStorage carries through any await. The first resilient site with a
 * timeout for that same instance and name within the call takes the mark. A service the handler calls with
 * ctx is another instance, so it never matches. Nothing is allocated (two properties on the
 * context), and pipelines only mark once a resilient method exists (wantHandlerMarks).
 */

let wanted = false;

/** @internal A handler-aware method exists (resilience calls this when it wraps one). */
export function wantHandlerMarks(): void {
  wanted = true;
}

/** @internal Whether pipelines should mark handler calls (read when they compile). */
export function handlerMarksWanted(): boolean {
  return wanted;
}

/** @internal Before a pipeline calls `self[key]` as the handler of `ctx`'s call. */
export function markHandler(ctx: AbortableCall, self: object, key: string | symbol): void {
  ctx._handlerSelf = self;
  ctx._handlerKey = key;
}

// The call a non-cancellable transaction left (runOutsideCallKeepingMark), for the mark
// lookup only: currentCall() stays undefined in there.
const left = new AsyncLocalStorage<AbortableCall>();

/**
 * @internal runOutsideCall(), keeping a pending handler mark reachable: a method run outside
 * the call by a non-cancellable @Transactional is still its call's handler, so the call still
 * holds (waits for) what its own @Timeout leaves running. Nothing in there is aborted: it
 * runs outside the call.
 */
export function runOutsideCallKeepingMark<R>(fn: () => R): R {
  const current = currentCall() as AbortableCall | undefined;

  // The call as it is here (an interceptor's attempt included), so an abort stays as narrow.
  if (current === undefined || ownerOf(current)._handlerSelf === undefined)
    return runOutsideCall(fn);

  return runOutsideCall(() => left.run(current, fn));
}

/**
 * @internal On entry to a resilient site of `self[key]` that has a timeout: the call it is
 * the handler of (the current one, an attempt included), taken once; else undefined.
 */
export function takeHandlerMark(self: object, key: string | symbol): AbortableCall | undefined {
  const call = (currentCall() as AbortableCall | undefined) ?? left.getStore();

  if (call === undefined) return undefined;

  const ctx = ownerOf(call);

  if (ctx._handlerSelf !== self || ctx._handlerKey !== key) return undefined;

  ctx._handlerSelf = undefined;
  ctx._handlerKey = undefined;

  return call;
}
