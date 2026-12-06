import type { AsyncMethod } from '../resilience.types';

/**
 * Works on a method that returns a promise (a sync method is a compile error: the wrapper is
 * async), or on a class: then it applies to its route, `@SubscribeMessage` and `@Process`
 * handlers.
 */
export interface ResilienceDecorator {
  <This, A extends unknown[], R>(
    value: AsyncMethod<This, A, R>,
    ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
  ): void;
  (value: abstract new (...args: never[]) => unknown, ctx: ClassDecoratorContext): void;
}
