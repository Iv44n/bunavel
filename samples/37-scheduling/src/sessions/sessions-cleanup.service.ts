import { Injectable, inject } from 'bunavel';
import { Cron } from 'bunavel/schedule';
import { SessionsService } from './sessions.service';

@Injectable()
export class SessionsCleanupService {
  private readonly sessions = inject(SessionsService);
  lastPurged = 0;

  /** Every five minutes (UTC), and once at boot. Runs in every process of the app. */
  @Cron('*/5 * * * *', { name: 'sessions.purge', timeZone: 'UTC', runOnInit: true })
  purgeExpired() {
    this.lastPurged = this.sessions.purgeExpired();
  }
}
