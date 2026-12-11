import type { FallbackOptions } from '../interfaces/fallback-options.interface';
import type { AsyncMethod, FallbackFn } from '../resilience.types';
import { decorator } from './resilience.wrapper';

type MethodDecorator<This, A extends unknown[], R> = (
  value: AsyncMethod<This, A, R>,
  ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
) => void;

/**
 * Answer with something else when the call still fails after every other stage (it is the
 * outermost one, so it also sees open breakers and full bulkheads). Give a method name of the
 * same class, called as `this[name](error, ...args)`, or a function called the same way.
 *
 *   @Fallback('cachedRates') @Retry()
 *   async rates(currency: string) { ... }
 *   cachedRates(error: unknown, currency: string) { return this.cache.get(currency); }
 */
export function Fallback<const K extends string | symbol>(
  method: K,
  options?: FallbackOptions,
): <This extends { [P in K]: (error: unknown, ...args: A) => unknown }, A extends unknown[], R>(
  value: AsyncMethod<This, A, R>,
  ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
) => void;
export function Fallback<A extends unknown[], R, This = unknown>(
  fn: (this: This, error: unknown, ...args: A) => R | PromiseLike<R>,
  options?: FallbackOptions,
): MethodDecorator<This, A, R>;

export function Fallback(
  target: string | symbol | Function,
  options: FallbackOptions = {},
): unknown {
  if (typeof target !== 'string' && typeof target !== 'symbol' && typeof target !== 'function')
    throw new TypeError('@Fallback: expected a method name or a function');

  if (options.handleIf !== undefined && typeof options.handleIf !== 'function')
    throw new TypeError('@Fallback: handleIf must be a function');

  return decorator('fallback', {
    target: target as string | symbol | FallbackFn,
    handleIf: options.handleIf,
  });
}
