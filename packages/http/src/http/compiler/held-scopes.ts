import { type CallAbort, heldWorkCap, waitHeld } from '@bunavel/core/internal';
import type { Context, RouteInfo } from '../context';

/** A call whose held work a scope waits for: a request, a gateway message. */
export interface HeldCall {
  readonly _call: CallAbort | undefined;
  readonly route: RouteInfo;
}

/** One request scope waiting for held work: `end` ends it (once). */
interface Held {
  readonly ctx: HeldCall;
  readonly end: () => void;
  readonly done: Promise<void>;
  /** What the warning says happens next. */
  readonly after: string;
}

/**
 * @internal Request scopes waiting for work an abort left running (an interceptor's next(), a
 * @Timeout on the handler) before they end: at most heldWorkCap(timeout()) ms each (the
 * app's shutdownTimeout when it is a positive number, else 30 s), after which they end with
 * a warning naming the route. close() waits for them (idle()) before the shutdown hooks
 * that close connections, then ends those still waiting (endAll()).
 */
export class HeldScopes {
  private readonly pending = new Set<Held>();

  constructor(public timeout: () => number) {}

  get size(): number {
    return this.pending.size;
  }

  /** A request without a scope: close() waits for its held work too. */
  track(ctx: Context): void {
    this.endWhenSettled(ctx, noop, 'no longer waiting for it');
  }

  /** Runs `end` once the work held on `ctx`'s request settled (capped); at once without any. */
  endWhenSettled(ctx: HeldCall, end: () => void, after = 'ending its request scope anyway'): void {
    const ms = ctx._call ? this.timeout() : 0;
    const waiting = waitHeld(ctx._call, ms);

    if (!waiting) return end();

    let ended = false;

    const once = () => {
      if (ended) return;

      ended = true;
      this.pending.delete(held);
      end();
    };

    const done = waiting.then((timedOut) => {
      // Not when close() already ended it (endAll() warned then).
      if (timedOut && !ended) warn(ctx, `is still going after ${heldWorkCap(ms)}ms`, after);

      once();
    });
    const held: Held = { ctx, end: once, done, after };

    this.pending.add(held);
  }

  /**
   * Resolves once every held scope ended, or after `ms` as close() bounds a stop (0 or less:
   * at once; Infinity: until held work ends, which its cap bounds).
   */
  async idle(ms: number): Promise<void> {
    if (this.pending.size === 0 || ms <= 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const all = (async () => {
      while (this.pending.size > 0) await Promise.allSettled([...this.pending].map((h) => h.done));
    })();
    // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms: those mean no limit.
    const bounded = Number.isFinite(ms) && ms <= 2 ** 31 - 1;
    const timedOut = new Promise<void>((resolve) => {
      if (bounded) timer = setTimeout(resolve, ms);
    });

    await (bounded ? Promise.race([all, timedOut]) : all);
    clearTimeout(timer);
  }

  /** Ends every scope still waiting (close() went on without them), with a warning. */
  endAll(): void {
    for (const held of this.pending) {
      warn(held.ctx, 'was still going when the app closed', held.after);
      held.end();
    }
  }
}

function warn(ctx: HeldCall, what: string, after: string): void {
  console.warn(
    `[bunavel] ${ctx.route.method} ${ctx.route.path}: work an abort left running ${what}; ${after}`,
  );
}

const noop = (): void => {};

/**
 * @internal Routes without request-scoped providers (keyed by their RouteInfo), and the app's
 * HeldScopes that tracks their held work: a request's CallAbort registers when work is held.
 */
export const untrackedHeld = new WeakMap<object, HeldScopes>();

/** For routes compiled without an app (none to wait on them). */
export const UNTRACKED = new HeldScopes(() => 0);
