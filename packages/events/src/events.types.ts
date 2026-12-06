import type { Register } from '@bunavel/http';

/**
 * Event payloads are typed from the app's Register, when provided:
 *
 *   declare module 'bunavel' {
 *     interface Register {
 *       events: { 'order.created': Order; 'user.deleted': { id: string } };
 *     }
 *   }
 *
 * Registered names get checked payloads in `emit()`, `emitAsync()`, `on()` and
 * `@OnEvent()`. Any other name (and every wildcard pattern) still works, with an
 * `unknown` payload.
 */
export type EventMap = Register extends { events: infer E } ? E : {};

/** A registered event name, or any other string or symbol. */
export type EventName = (keyof EventMap & string) | (string & {}) | symbol;

/** The payload type for a name: registered → its type; anything else → `unknown`. */
export type EventPayload<K> = K extends keyof EventMap ? EventMap[K] : unknown;

/** `emit(name, payload)` arguments: the payload may be left out when it can be undefined. */
export type EmitArgs<K> =
  undefined extends EventPayload<K> ? [payload?: EventPayload<K>] : [payload: EventPayload<K>];

// Method syntax makes the parameter bivariant, so an untyped listener may declare
// whatever payload type it expects (as with @OnRedisMessage).
interface LooseShape<This> {
  method(this: This, payload: unknown, event: string | symbol): unknown;
}

/**
 * A listener for payload `P`. For a registered name the payload parameter is
 * checked (strictly); for an unknown payload the listener may declare any type.
 */
export type EventListener<P, This = unknown> = unknown extends P
  ? LooseShape<This>['method']
  : (this: This, payload: P, event: string | symbol) => unknown;

/** Flattens `name | names[]` to the union of names. */
export type NamesOf<E> = E extends readonly (infer N)[] ? N : E;

/** Removes the listener (every name it was registered for). Idempotent. */
export type Unsubscribe = () => void;

export type Key = string | symbol;
export type Fn = (payload: unknown, event: Key) => unknown;
