import { Injectable, inject } from 'bunavel';
import { Scheduled } from 'bunavel/queue';
import { MailerService } from '../emails/mailer.service';
import type { StatsSnapshot } from './interfaces/stats-snapshot.interface';

@Injectable()
export class StatsService {
  private readonly mailer = inject(MailerService);
  readonly snapshots: StatsSnapshot[] = [];

  /**
   * Once a minute, across every instance of the app: one instance runs each tick. An `every`
   * schedule runs its first tick when its job scheduler is first registered in Redis; a restart
   * finds the scheduler there and keeps its timing.
   */
  @Scheduled({ every: 60_000 }, { name: 'stats.snapshot', jobOptions: { attempts: 1 } })
  snapshot() {
    this.snapshots.push({ at: new Date().toISOString(), sent: this.mailer.sent.length });
  }
}
