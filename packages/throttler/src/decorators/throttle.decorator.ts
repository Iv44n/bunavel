import type { ThrottleOverride } from '../interfaces/throttle-override.interface';
import { throttleKey } from '../throttler.constants';
import type { Decorator } from '../throttler.types';
import { checkLimit } from '../utils/check-limit.util';
import { checkTtl } from '../utils/check-ttl.util';
import { many } from '../utils/many.util';

/**
 * Override named limits for a controller or route (Nest's @Throttle). A method's override
 * replaces its controller's for the same name; other names keep their configured values.
 *
 *   @Throttle({ default: { limit: 3, ttl: minutes(1) } })
 *   @Throttle({ short: { limit: 1 }, long: { limit: (ctx) => (ctx.user ? 1000 : 100) } })
 */
export function Throttle(overrides: Record<string, ThrottleOverride>): Decorator {
  const names = Object.keys(overrides);
  if (names.length === 0) throw new Error('@Throttle() needs at least one named limit');
  for (const [name, o] of Object.entries(overrides)) {
    if (o.ttl !== undefined) checkTtl(o.ttl, `@Throttle({ ${name} })`);
    if (typeof o.limit === 'number') checkLimit(o.limit, `@Throttle({ ${name} })`);
  }
  return many(names.map((name): [unknown, unknown] => [throttleKey(name), overrides[name]]));
}
