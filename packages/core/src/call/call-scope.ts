import { AsyncLocalStorage } from 'node:async_hooks';
import type { CallScope } from '../interfaces/call-scope.interface';

// The context of the call a piece of code runs in, wherever the call reaches: services,
// @Transactional methods, resilient methods, bus handlers.
const calls = new AsyncLocalStorage<CallScope>();

/** @internal Runs `fn(scope)` as the current call. */
export function runInCall<S extends CallScope, R>(scope: S, fn: (scope: S) => R): R {
  return calls.run(scope, fn, scope);
}

/**
 * The call (HTTP request, microservice message, GraphQL resolver) this code runs in, if any:
 * its `signal`, `aborted` and `throwIfAborted()` reach services the handler calls without
 * passing a context along.
 */
export function currentCall(): CallScope | undefined {
  return calls.getStore();
}

/**
 * The current call's signal, if code runs in one: aborts when the client goes away, an
 * interceptor's timeout fires, and so on. Pass it to fetch() or a driver.
 *
 *   const res = await fetch(url, { signal: callSignal() });
 */
export function callSignal(): AbortSignal | undefined {
  return calls.getStore()?.signal;
}

/** A checkpoint: throws the abort's reason if the current call was aborted. */
export function throwIfCallAborted(): void {
  calls.getStore()?.throwIfAborted();
}

/** @internal Runs `fn` outside the current call scope, observed call included. */
export function exitCall<R>(fn: () => R): R {
  return calls.getStore() === undefined ? fn() : calls.exit(fn);
}

/** Set by the observability module: runs `fn` keeping the call's observed call current. */
let keepObserved: (<R>(call: CallScope, fn: () => R) => R) | undefined;

/** @internal */
export function setKeepObserved(hook: <R>(call: CallScope, fn: () => R) => R): void {
  keepObserved = hook;
}

/**
 * Runs `fn` outside the current call: work that should outlive it (a background job, a
 * fire-and-forget write) isn't stopped when the call aborts, and its transactions commit.
 *
 *   runOutsideCall(() => void this.audit.record(event));
 */
export function runOutsideCall<R>(fn: () => R): R {
  const call = calls.getStore();

  if (call === undefined) return fn();

  // Outside the call's cancellation, not its observability: log lines and spans of work it
  // starts still belong to its request (see ObservedCall.rideOn).
  return calls.exit(keepObserved ? () => keepObserved!(call, fn) : fn);
}
