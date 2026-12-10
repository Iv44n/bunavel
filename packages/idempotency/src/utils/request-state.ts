/** How the claimed request ended, as far as the key is concerned. */
export type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

/** A key one attempt of this request holds, until it is stored or released. */
export interface HeldClaim {
  /** The store's key. */
  key: string;
  token: string;
  /** The key as the client sent it, and its scope (for events). */
  clientKey: string;
  scope: string;
  ttl: number;
  /**
   * - `running`: the handler hasn't finished.
   * - `respond`: it finished, and the response the middleware sees is its answer to judge.
   * - `late`: the response went out without it (a timeout or a disconnect answered first):
   *   the interceptor stores or releases on its own once the handler really ends.
   */
  phase: 'running' | 'respond' | 'late';
  /** With `late`: the maxHeldWork timer, and whether it fired (renewal stopped). */
  cap?: ReturnType<typeof setTimeout>;
  abandoned?: boolean;
  /** With `respond`: release rather than store (a failure, a stream, an oversized body). */
  release: string | undefined;
}

/** What the interceptor and the middleware share about one request. */
export interface RequestState {
  /** An attempt is claiming or running (a second interceptor, global and per route, passes). */
  active: boolean;
  claim: HeldClaim | undefined;
  /**
   * The handler's own promise, recorded by `@Idempotent()`'s wrapper, so the interceptor sees
   * the handler end even when an inner `next({ signal })` gave up on it earlier.
   */
  handler: { promise: Promise<unknown>; settled: boolean } | undefined;
  /** The default fingerprint, computed once per request (retry attempts reuse it). */
  fingerprint: { value: string; oversized: boolean } | undefined;
}

/** @internal */
export const requestStates = new WeakMap<object, RequestState>();

export const newState = (): RequestState => ({
  active: false,
  claim: undefined,
  handler: undefined,
  fingerprint: undefined,
});
