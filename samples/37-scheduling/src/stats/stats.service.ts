import { Injectable, inject } from 'bunavel';
import { Interval, Timeout } from 'bunavel/schedule';
import { SessionsService } from '../sessions/sessions.service';
import type { Stats } from './interfaces/stats.interface';

/** Stats that are costly to compute, so they are cached and refreshed on a timer. */
@Injectable()
export class StatsService {
  private readonly sessions = inject(SessionsService);
  private stats: Stats = { activeSessions: 0, users: 0, refreshedAt: null, refreshes: 0 };

  current(): Stats {
    return this.stats;
  }

  /** Once, half a second after boot: fill the cache before the first interval tick. */
  @Timeout(500, { name: 'stats.warm' })
  warm() {
    this.refresh();
  }

  /** Every ten seconds. A tick that comes while a refresh is still running is skipped. */
  @Interval(10_000, { name: 'stats.refresh' })
  refresh() {
    const sessions = this.sessions.findAll();

    this.stats = {
      activeSessions: sessions.length,
      users: new Set(sessions.map((s) => s.user)).size,
      refreshedAt: new Date().toISOString(),
      refreshes: this.stats.refreshes + 1,
    };
  }
}
