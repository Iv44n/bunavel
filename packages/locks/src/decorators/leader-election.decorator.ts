import type { LeaderDef, LeaderHooks } from '../interfaces/leader-hooks.interface';
import { LEADER } from '../locks.constants';
import type { Duration } from '../locks.types';
import { toMs } from '../utils/to-ms';

/**
 * Keep this singleton provider active on one instance of the app (Nest's
 * `@LeaderElection()`). Election starts at bootstrap: the instance that takes the lease
 * `key` is leader and gets `onLeadershipAcquired(lock)`; the others retry every `ttl / 3`.
 * When the leader closes it gets `onLeadershipLost('shutdown')` and releases the lease; when
 * it dies, the lease expires after `ttl` and another instance takes over.
 */
export function LeaderElection(key: string, options: { ttl?: Duration } = {}) {
  if (typeof key !== 'string' || key === '')
    throw new TypeError(`@LeaderElection: key must be a non-empty string, got ${String(key)}`);
  const ttl = options.ttl === undefined ? undefined : toMs(options.ttl, '@LeaderElection ttl');
  return <C extends abstract new (...args: never[]) => LeaderHooks>(
    _target: C,
    ctx: ClassDecoratorContext<C>,
  ): void => {
    ctx.metadata[LEADER] = { key, ttl } satisfies LeaderDef;
  };
}
