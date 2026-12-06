import type { LeadershipLostReason } from '../locks.types';
import type { LockContext } from './lock-context.interface';

/** Hooks of a `@LeaderElection` provider. Both are optional; implement at least one. */
export interface LeaderHooks {
  /** Called when this instance becomes leader. `lock.signal` aborts if leadership is lost. */
  onLeadershipAcquired?(lock: LockContext): unknown;
  /**
   * Called when this instance stops being leader. For 'shutdown' and 'error', it runs
   * before the lease is released, so no other instance leads yet. For 'lost', the lease is
   * already gone and another instance may lead by then. `lock.signal` has aborted in every
   * case, possibly while onLeadershipAcquired is still running.
   */
  onLeadershipLost?(reason: LeadershipLostReason): unknown;
}

/** @internal */
export interface LeaderDef {
  key: string;
  ttl: number | undefined;
}
