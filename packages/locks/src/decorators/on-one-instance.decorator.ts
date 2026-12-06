import type { LockDecoratorOptions } from '../interfaces/lock-decorator-options.interface';
import { lockDecorator } from './lock-method.wrapper';

/**
 * Run this method on one instance of the app at a time (Nest's `@OnOneInstance()`). Made for
 * `@Cron`/`@Interval`/`@Timeout`, which fire on every instance, and works on any provider
 * method. The first instance to call it takes a lease named `<key>:owner` and keeps it
 * (renewing) while it is up, so it runs every later call too; other instances skip the call
 * (resolving undefined, with a debug log). If the owner dies, its lease expires after `ttl`
 * and the next instance to call takes over. On shutdown the lease is handed back.
 *
 * Calls on the owner can overlap each other; add `@WithoutOverlapping()` to prevent that.
 * With `{ context: true }`, its last parameter `lock?: LockContext` gets the fencing token and
 * signal. A subclass override that calls `super` with the same key is skipped by its own
 * lock (locks are not reentrant): give the override its own `key`.
 */
export function OnOneInstance<const O extends LockDecoratorOptions = {}>(options: O = {} as O) {
  return lockDecorator('oneInstance', options);
}
