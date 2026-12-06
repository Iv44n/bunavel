import { skipAllKey, skipKey } from '../throttler.constants';
import type { Decorator, SkipLevel } from '../throttler.types';
import { many } from '../utils/many.util';

/**
 * Skip rate limiting for a controller or route. With no argument every throttler is
 * skipped (unlike Nest, where it skips only the one named 'default'). Pass names to skip
 * some, and `false` to re-enable on a method what its controller skips. A method's
 * decorator wins over its controller's, named or not; then a named skip wins over an
 * all-skip at the same level:
 *
 *   @SkipThrottle()                    // all
 *   @SkipThrottle({ short: true })     // just 'short'
 *   @SkipThrottle(false)               // on a method: undo the controller's skip
 */
export function SkipThrottle(skip: boolean | Record<string, boolean> = true): Decorator {
  return (target, ctx) => {
    const level: SkipLevel = ctx.kind === 'class' ? 'class' : 'method';
    const pairs: Array<[unknown, unknown]> =
      typeof skip === 'boolean'
        ? [[skipAllKey(level), skip]]
        : Object.entries(skip).map(([name, value]) => [skipKey(name, level), value]);
    many(pairs)(target, ctx);
  };
}
