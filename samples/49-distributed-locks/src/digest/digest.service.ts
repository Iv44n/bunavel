import { inject } from 'bunavel';
import { LeaderElection, type LeadershipLostReason, type LockContext } from 'bunavel/locks';
import { Instance } from '../instance/instance';

export const DIGEST_LEADER = 'digest-leader';

/**
 * Sends the activity digest from one instance at a time. The others stand by and retry every
 * `ttl / 3`; when the leader closes or dies, one of them takes over.
 */
@LeaderElection(DIGEST_LEADER, { ttl: '3s' })
export class DigestService {
  /** Time between two digests, in ms. */
  everyMs = 1_000;
  sent = 0;
  private readonly instance = inject(Instance);

  // Runs for the whole term: it must return once the signal aborts.
  async onLeadershipAcquired(lock: LockContext) {
    console.log(`${this.instance.id} leads ${lock.key} (token ${lock.fencingToken})`);

    while (!lock.signal.aborted) {
      this.sent++;
      await Bun.sleep(this.everyMs);
    }
  }

  onLeadershipLost(reason: LeadershipLostReason) {
    console.log(`${this.instance.id} stopped leading (${reason})`);
  }
}
