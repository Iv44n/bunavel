import { InjectionToken } from './tokens';

/**
 * Provider lifetimes, as in Nest:
 * - `DEFAULT`: one instance for the whole app (a singleton).
 * - `REQUEST`: one instance per HTTP request (per connection for WebSocket gateways).
 *   Anything that injects it becomes request-scoped too, up to the controller.
 * - `TRANSIENT`: a new instance for every class that injects it.
 */
export const Scope = {
  DEFAULT: 'default',
  REQUEST: 'request',
  TRANSIENT: 'transient',
} as const;
export type Scope = (typeof Scope)[keyof typeof Scope];

/**
 * The current request inside a request-scoped provider (`@bunavel/http` exports it typed
 * as `Context`). Injecting it makes the provider request-scoped, like any request-scoped
 * dependency.
 * @internal
 */
export const REQUEST = new InjectionToken<unknown>('REQUEST');

/** Called on request-scoped (and request-created transient) instances when their request ends. */
export interface OnRequestDestroy {
  onRequestDestroy(): unknown;
}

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

function runDestroy(list: OnRequestDestroy[], from: number): void | Promise<void> {
  for (let i = from; i >= 0; i--) {
    const instance = list[i]!;
    let out: unknown;
    try {
      out = instance.onRequestDestroy();
    } catch (error) {
      logDestroyError(instance, error);
      continue;
    }
    if (out instanceof Promise) {
      return out.then(
        () => runDestroy(list, i - 1),
        (error: unknown) => {
          logDestroyError(instance, error);
          return runDestroy(list, i - 1);
        },
      );
    }
  }
}

function logDestroyError(instance: object, error: unknown): void {
  console.error(
    `[bunavel] onRequestDestroy failed in ${instance.constructor?.name ?? 'provider'}:`,
    error,
  );
}

/**
 * Thrown while resolving something request-scoped with no request in progress. During
 * boot the container catches it to mark every provider on the way up as request-scoped
 * (Nest's scope bubbling); anywhere else it explains what went wrong.
 */
export class RequestScopeRequiredError extends Error {
  constructor(readonly chain: string[]) {
    super(
      `${chain[0]} is request-scoped${chain.length > 1 ? ` (it injects ${chain.slice(1).join(' → ')})` : ''}, ` +
        'so it only exists inside a request. Inject it from a request-scoped provider or a controller, ' +
        'or resolve it with moduleRef.resolve(token, scope).',
    );
  }
}
