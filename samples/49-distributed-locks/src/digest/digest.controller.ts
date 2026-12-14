import { Controller, Get, inject } from 'bunavel';
import { Locks } from 'bunavel/locks';
import { Instance } from '../instance/instance';
import { DIGEST_LEADER, DigestService } from './digest.service';

@Controller('/status')
export class DigestController {
  private readonly locks = inject(Locks);
  private readonly digest = inject(DigestService);
  private readonly instance = inject(Instance);

  @Get('/')
  status() {
    return {
      instance: this.instance.id,
      leader: this.locks.isLeader(DIGEST_LEADER),
      digestsSent: this.digest.sent,
    };
  }
}
