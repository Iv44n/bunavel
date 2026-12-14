import { inject } from 'bunavel';
import { OnWorkerEvent, Process, Processor, queueToken, type Job, type JobOf } from 'bunavel/queue';
import { UsersRepository } from '../users/users.repository';
import { DigestQueue } from './digest.queue';
import { DigestService } from './digest.service';
import { dayRange } from './utils/days.util';

/** Subscribers read, and `send` jobs added, per page. */
const PAGE = 500;

@Processor(DigestQueue, { concurrency: 5 })
export class DigestConsumer {
  private readonly queue = inject(queueToken(DigestQueue));
  private readonly users = inject(UsersRepository);
  private readonly digest = inject(DigestService);

  /** Computes the day's digest once, then fans it out: one `send` job per subscriber. */
  @Process('plan')
  async plan(job: JobOf<typeof DigestQueue, 'plan'>) {
    const { day } = job.data;
    const summary = this.digest.summary(day);

    if (!summary) return { recipients: 0 };

    const { until } = dayRange(day);
    let recipients = 0;
    let afterId = 0;

    for (;;) {
      const ids = this.users.subscriberIds(until, afterId, PAGE);

      if (ids.length === 0) break;

      // Job ids per user and day: if this job is retried, the jobs it already added are kept.
      await this.queue.addBulk(
        ids.map((userId) => ({
          name: 'send' as const,
          data: { userId, summary },
          opts: { jobId: `digest-${day}-${userId}` },
        })),
      );
      recipients += ids.length;
      afterId = ids.at(-1)!;
    }

    return { recipients };
  }

  @Process('send')
  send(job: JobOf<typeof DigestQueue, 'send'>) {
    return this.digest.sendTo(job.data.userId, job.data.summary);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {
    console.warn(`digest job ${job?.id} failed (try ${job?.attemptsMade}): ${error.message}`);
  }
}
