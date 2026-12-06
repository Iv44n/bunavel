import type { OnRequestDestroy } from '../interfaces/on-request-destroy.interface';
import { runDestroy } from '../utils/run-destroy';

/**
 * One request's provider instances (Nest's `ContextId`). The HTTP layer creates one per
 * request on routes that need it; create your own to resolve request-scoped providers
 * outside a request (tests, jobs): `moduleRef.resolve(Token, new RequestScope(fakeRequest))`.
 */
export class RequestScope {
  /** @internal Keyed by provider record. */
  readonly instances = new Map<object, unknown>();
  /** @internal Instances with an onRequestDestroy hook, in construction order. */
  destroyable: OnRequestDestroy[] | undefined = undefined;
  /** @internal Set when the scope outlives its request (a WebSocket connection took it over). */
  detached = false;
  private _ended = false;

  /** True once end() ran: nothing more can be resolved in it. */
  get ended(): boolean {
    return this._ended;
  }

  constructor(
    /** What `inject(REQUEST)` returns in this scope. */
    readonly request?: unknown,
  ) {}

  /**
   * Run `onRequestDestroy` on every instance this scope created, dependents first. Runs
   * once; a throwing hook is logged and the rest still run. Returns a promise only when
   * some hook is async (it never rejects).
   */
  end(): void | Promise<void> {
    if (this._ended) return;
    this._ended = true;
    const list = this.destroyable;
    if (list) return runDestroy(list, list.length - 1);
  }
}
