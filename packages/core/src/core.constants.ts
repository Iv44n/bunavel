import { InjectionToken } from './di/injection-token';

export const MODULE = Symbol.for('bunavel:module');

/**
 * @internal A framework-only lifecycle hook, run after every app's onApplicationShutdown: for
 * what must outlive them (the logger's output, so their shutdown lines are written).
 */
export const AFTER_SHUTDOWN_HOOK = 'onFrameworkShutdown';
export const INJECTABLE = Symbol.for('bunavel:injectable');

/**
 * Provider lifetimes:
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
