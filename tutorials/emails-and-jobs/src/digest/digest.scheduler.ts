import { Injectable, inject } from 'bunavel';
import { queueToken } from 'bunavel/queue';
import { Cron } from 'bunavel/schedule';
import { DigestQueue } from './digest.queue';
import { previousDay } from './utils/days.util';

@Injectable()
export class DigestScheduler {
  private readonly queue = inject(queueToken(DigestQueue));

  /**
   * Every day at 08:00 UTC, plan the digest of the day before. @Cron runs in every instance of
   * the app; the job id is the day, so BullMQ keeps one job however many instances add it.
   */
  @Cron('0 8 * * *', { name: 'daily-digest', timeZone: 'UTC' })
  async daily() {
    await this.plan(previousDay(new Date()));
  }

  /** Adds the day's `plan` job, unless it exists: then says what state it is in. */
  async plan(day: string) {
    const jobId = `digest-${day}`;
    const existing = await this.queue.getJob(jobId);

    if (existing) return { day, jobId, added: false, state: await existing.getState() };

    // Another instance may add it at the same moment: the job id still keeps one.
    await this.queue.add('plan', { day }, { jobId });

    return { day, jobId, added: true, state: 'waiting' };
  }
}
