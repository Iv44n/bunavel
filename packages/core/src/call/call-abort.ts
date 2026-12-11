/**
 * @internal One call's abort state: its base signal (the client going away, a transport's
 * cancel or deadline) plus aborts from interceptors (`next({ signal })`) and resilience
 * timeouts. Built only when something needs more than the base signal, and its own
 * AbortSignal only when someone reads it: most calls never abort and never look.
 */
export class CallAbort {
  private _aborted = false;
  private _reason: unknown = undefined;
  private controller: AbortController | undefined;
  private _signal: AbortSignal | undefined;
  /** Set once an interceptor's `next({ signal })` ran in this call: code may run in an attempt. */
  attempts = false;
  /** The reasons this call's attempts were aborted with (an aborted `next({ signal })`). */
  private attemptReasons: unknown[] | undefined;
  /** Work an abort left running, still going: the call isn't over until none is. */
  private holding = 0;
  /** Resolves when `holding` drops to 0; re-armed by the next hold() after that. */
  private idle: { promise: Promise<void>; resolve: () => void } | undefined;

  constructor(
    private readonly base: AbortSignal | undefined,
    /** An attempt's: the call (or attempt) it follows, read lazily (no signal built for it). */
    private readonly parent?: CallAbort,
  ) {}

  /** Whether the call was aborted (by its base signal, its parent, or otherwise). Allocates nothing. */
  get aborted(): boolean {
    if (this._aborted) return true;

    const base = this.base;

    if (base?.aborted) return this.follow(base.reason);

    const parent = this.parent;

    if (parent?.aborted) return this.follow(parent.reason);

    return false;
  }

  private follow(reason: unknown): true {
    this._aborted = true;
    this._reason = reason;
    this.controller?.abort(reason);

    return true;
  }

  /** Why the call was aborted (undefined while it wasn't). */
  get reason(): unknown {
    return this.aborted ? this._reason : undefined;
  }

  /**
   * The call's signal: aborts with the first abort's reason, whatever its source. It follows
   * the base signal through AbortSignal.any(), which holds it weakly: a base that outlives
   * the call (a WebSocket connection's) doesn't keep every call's signal alive.
   */
  get signal(): AbortSignal {
    if (this._signal) return this._signal;

    const controller = (this.controller = new AbortController());

    if (this.aborted) controller.abort(this._reason);

    // An attempt's signal follows its parent's (built now, as this one is read).
    const base = this.base ?? this.parent?.signal;

    return (this._signal =
      base && !controller.signal.aborted
        ? AbortSignal.any([base, controller.signal])
        : controller.signal);
  }

  /** Aborts the call with `reason`; a call already aborted keeps its first reason. */
  abort(reason: unknown): void {
    // Through the getter: a base signal that aborted first keeps its reason.
    if (this.aborted) return;

    this._aborted = true;
    this._reason = reason;
    this.controller?.abort(reason);
  }

  throwIfAborted(): void {
    if (this.aborted) throw this._reason;
  }

  /** Records why one of the call's attempts (a `next({ signal })`) was aborted. */
  attemptAborted(reason: unknown): void {
    (this.attemptReasons ??= []).push(reason);
  }

  /** Whether `error` is the reason the call, or one of its attempts, was aborted with. */
  isAbortReason(error: unknown): boolean {
    if (this.aborted && error === this._reason) return true;

    return this.attemptReasons !== undefined && this.attemptReasons.includes(error);
  }

  /** Called when held work starts while none was (a transport tracks the call for close()). */
  onHold: (() => void) | undefined = undefined;

  /** Keeps the call open until `work` (left running by an abort) settles. */
  hold(work: PromiseLike<unknown>): void {
    if (++this.holding === 1) this.onHold?.();

    const release = () => {
      if (--this.holding > 0) return;

      const idle = this.idle;

      this.idle = undefined;
      idle?.resolve();
    };

    Promise.resolve(work).then(release, release);
  }

  /**
   * Resolves once no held work (see hold()) is still running, holds added meanwhile
   * included; undefined when none is, so callers stay synchronous.
   */
  settled(): Promise<void> | undefined {
    if (this.holding === 0) return undefined;

    if (!this.idle) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));

      this.idle = { promise, resolve };
    }

    return this.idle.promise;
  }
}

/** How long held work keeps its call open when the configured timeout isn't a positive number. */
export const HELD_WORK_CAP = 30_000;

/**
 * @internal The cap on held work for a configured timeout: the timeout when it is a positive
 * number of ms (up to 2^31-1), else HELD_WORK_CAP. Held work always ends eventually.
 */
export function heldWorkCap(timeout: number): number {
  return timeout > 0 && timeout <= 2 ** 31 - 1 ? timeout : HELD_WORK_CAP;
}

/**
 * @internal Waits for the work held on `call` (see CallAbort.hold), at most heldWorkCap(ms):
 * resolves true when it was still running then (the caller ends what it held anyway, with
 * a warning). The timer is unref'd: it never keeps the process alive. Undefined when nothing
 * is held, so callers stay synchronous.
 */
export function waitHeld(call: CallAbort | undefined, ms: number): Promise<boolean> | undefined {
  const held = call?.settled();

  if (!held) return undefined;

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), heldWorkCap(ms));

    timer.unref();
    void held.then(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}
