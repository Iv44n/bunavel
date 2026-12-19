import type { ObservedCall } from './observed-call';

/**
 * Sends a fetch a package already observes as `call`, ending `call` itself once the response
 * is complete; or returns undefined to leave the call to the package. Set by a tracer that
 * reads more of some requests than the package does (LLM calls).
 */
export type ClientFetchAdopter = (
  call: ObservedCall,
  url: URL,
  init: RequestInit,
  send: () => Promise<Response>,
) => Promise<Response> | undefined;

/** The fetch init objects a package observes, by the call that observes them. */
const marked = new WeakMap<object, ObservedCall>();
let adopter: ClientFetchAdopter | undefined;

/**
 * @internal Marks `init` as the init of a fetch `call` observes (a CLIENT span with the trace
 * context written): a traced global fetch given this very init, inside `call`, adds nothing.
 */
export function markClientFetch(init: object, call: ObservedCall): void {
  marked.set(init, call);
}

/** @internal The call that observes the fetch `init` belongs to, if a package marked it. */
export function clientFetchCall(init: unknown): ObservedCall | undefined {
  return typeof init === 'object' && init !== null ? marked.get(init) : undefined;
}

/** @internal Set by a tracer: see ClientFetchAdopter. */
export function setClientFetchAdopter(fn: ClientFetchAdopter): void {
  adopter = fn;
}

/**
 * @internal Sends a fetch `call` observes through the tracer's adopter, when it takes it: the
 * adopter then ends `call`. Undefined when it doesn't: the caller sends it and ends `call`.
 */
export function adoptClientFetch(
  call: ObservedCall,
  url: URL,
  init: RequestInit,
  send: () => Promise<Response>,
): Promise<Response> | undefined {
  return adopter?.(call, url, init, send);
}
