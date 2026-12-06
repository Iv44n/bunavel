import type { Duration } from '../locks.types';

export interface LockDecoratorOptions {
  /**
   * Lock key, shared by every instance of the app. Default `ClassName.method`. With both
   * decorators on one method, give it once (or the same on both).
   */
  key?: string;
  /** Lease length. Default: LocksModule's `ttl`. Renewed every `ttl / 3` while held. */
  ttl?: Duration;
  /**
   * Pass the lock's context (fencing token, signal) to the method, in its last parameter,
   * which must then be declared `lock?: LockContext`. Default false: arguments are passed
   * through untouched. With both decorators on a method, set it on each. Don't give an
   * earlier parameter a default value: it shrinks `length`, which locates the slot. With no
   * parameter left before it, that fails at class definition; otherwise the first call
   * throws, because a real argument sits in the computed slot.
   */
  context?: boolean;
}
