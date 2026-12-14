import { ConflictException, Injectable, inject } from 'bunavel';
import { Locks } from 'bunavel/locks';
import { Instance } from '../instance/instance';

@Injectable()
export class ReportsService {
  /** How long a rebuild takes, in ms. */
  workMs = 300;
  private readonly locks = inject(Locks);
  private readonly instance = inject(Instance);

  /** One rebuild per report at a time, across every instance; a second one is refused. */
  async rebuild(name: string) {
    // null when another caller holds the key; released when the block ends, even on a throw.
    await using lock = await this.locks.acquire(`reports:${name}`);

    if (!lock) throw new ConflictException(`Report ${name} is already being rebuilt`);

    await Bun.sleep(this.workMs);

    return { name, instance: this.instance.id, fencingToken: lock.fencingToken };
  }
}
