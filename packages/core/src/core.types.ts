import type { InjectionToken } from './di/injection-token';

export type Class<T = unknown> = new (...args: never[]) => T;
export type AbstractClass<T = unknown> = abstract new (...args: never[]) => T;

export type Token<T = unknown> = Class<T> | AbstractClass<T> | InjectionToken<T>;

/** True only if A and B are the same type (not merely assignable). */
export type Exact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/**
 * Decorator return type that turns a handler/ctx mismatch into a compile error.
 * Method parameters are checked bivariantly, so without this a handler typed
 * for a *wider* schema than the route declares would still compile.
 */
export type CtxCheck<Actual, Expected> = unknown extends Actual
  ? void
  : Exact<Actual, Expected> extends true
    ? void
    : 'Handler ctx type does not match the route schema';
