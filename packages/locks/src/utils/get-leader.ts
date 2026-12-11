import type { LeaderDef } from '../interfaces/leader-hooks.interface';
import { LEADER } from '../locks.constants';

/** @internal The class's own @LeaderElection (a subclass is not a second candidate). */
export function getLeader(target: Function): LeaderDef | undefined {
  const meta = target[Symbol.metadata];

  return meta && Object.hasOwn(meta, LEADER) ? (meta[LEADER] as LeaderDef) : undefined;
}
