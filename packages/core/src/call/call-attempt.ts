import type { AbortableCall } from '../interfaces/call-scope.interface';
import { CallAbort } from './call-abort';
import { currentCall } from './call-scope';

/**
 * @internal What one interceptor's `next({ signal })` runs: the rest of the chain, as the
 * current call. Its signal follows the call's (or the enclosing attempt's), and next()
 * aborts it when its own signal aborts while it is still running (see nextOf); once that
 * next() settled, the signal no longer applies, so a stream it returned runs on. The call
 * itself, and a later next(), don't see that signal's abort.
 */
export class CallAttempt implements AbortableCall {
  readonly abort: CallAbort;

  constructor(
    /** The context of the call (Context, RpcContext, ...) this attempt belongs to. */
    readonly owner: AbortableCall,
    parent: CallAbort,
  ) {
    // Lazily: no signal is built for it (or its parent) until someone reads one.
    this.abort = new CallAbort(undefined, parent);
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  get aborted(): boolean {
    return this.abort.aborted;
  }

  throwIfAborted(): void {
    this.abort.throwIfAborted();
  }

  get _baseSignal(): AbortSignal | undefined {
    return this.owner._baseSignal;
  }

  _callAbort(): CallAbort {
    return this.abort;
  }

  _holder(): CallAbort {
    return holderOf(this.owner);
  }

  /** The owner's observed call (see ObservedCall.rideOn): code in an attempt logs as the call. */
  get _observed(): unknown {
    return (this.owner as { _observed?: unknown })._observed;
  }
}

/** @internal Where work an abort left running is held: the call that answers the client. */
export function holderOf(call: AbortableCall): CallAbort {
  return call._holder ? call._holder() : call._callAbort();
}

/**
 * @internal The abort state code running now sees for `owner`'s call: the attempt it runs in
 * (see CallAttempt), else the call's own. Looks at the current call only once an attempt
 * started, so calls without `next({ signal })` pay nothing.
 */
export function abortFor(owner: AbortableCall, call: CallAbort): CallAbort {
  if (!call.attempts) return call;

  const current = currentCall();

  return current instanceof CallAttempt && current.owner === owner ? current.abort : call;
}

/** @internal The context a call or attempt belongs to (an attempt's owner). */
export function ownerOf(call: AbortableCall): AbortableCall {
  return call instanceof CallAttempt ? call.owner : call;
}
