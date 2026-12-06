import type { LockDecoratorOptions } from '../interfaces/lock-decorator-options.interface';
import { lockDecorator } from './lock-method.wrapper';

/**
 * Never run this method twice at once, across every instance (Nest's `@WithoutOverlapping()`).
 * Each call takes the lock `<key>` for its run (renewing it), and a call that finds it held
 * is skipped (resolving undefined, with a debug log). With `@OnOneInstance()`, both use the
 * same key. With `{ context: true }`, a trailing `lock?: LockContext` gets this run's lock.
 * Not reentrant: an override calling `super` under the same key would skip it.
 */
export function WithoutOverlapping<const O extends LockDecoratorOptions = {}>(
  options: O = {} as O,
) {
  return lockDecorator('withoutOverlapping', options);
}
