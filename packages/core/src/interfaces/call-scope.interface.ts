import type { CallAbort } from '../call/call-abort';

/**
 * One call the framework runs: an HTTP request, a microservice message, a GraphQL resolver.
 * Its signal aborts when the client goes away (or the transport cancels the call), when an
 * interceptor's `next({ signal })` signal aborts, or when a resilience `@Timeout` on the
 * handler gives up. Cancellation is cooperative: code that never looks keeps running.
 */
export interface CallScope {
  /** Aborts with the first abort's reason. Pass it to fetch(), drivers, long waits. */
  readonly signal: AbortSignal;
  /** Whether the call was aborted. Cheaper than reading `signal`. */
  readonly aborted: boolean;
  /** Throws the abort's reason if the call was aborted: a checkpoint between two steps. */
  throwIfAborted(): void;
}

/** @internal A context whose call the framework can abort and race. */
export interface AbortableCall extends CallScope {
  /** The signal the call starts with: the client's, or the transport's cancel/deadline. */
  readonly _baseSignal: AbortSignal | undefined;
  /** The call's abort state, built on first use. */
  _callAbort(): CallAbort;
  /**
   * Where work an abort left running is held (see CallAbort.hold), when not the call's own
   * state: a resolver's is the HTTP request's, which owns the RequestScope.
   */
  _holder?(): CallAbort;
  /** The instance and method the pipeline calls as this call's handler (see markHandler). */
  _handlerSelf?: object | undefined;
  _handlerKey?: string | symbol | undefined;
}
