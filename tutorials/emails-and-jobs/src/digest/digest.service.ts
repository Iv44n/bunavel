import { Injectable, inject } from 'bunavel';
import { Mailer, MailSendError } from 'bunavel/mail';
import { UnrecoverableError } from 'bunavel/queue';
import { digestEmail, type DigestSummary } from '../emails/emails';
import { UnsubscribeLinks } from '../users/unsubscribe-links';
import { UsersRepository } from '../users/users.repository';
import { dayRange } from './utils/days.util';

/** How many newcomers the digest names; the rest are counted. */
const NAMED = 5;

/** Builds a day's digest, and sends it to one user. */
@Injectable()
export class DigestService {
  private readonly users = inject(UsersRepository);
  private readonly mailer = inject(Mailer);
  private readonly links = inject(UnsubscribeLinks);

  /** What happened on `day`, or null when nobody joined. Called once per day, by `plan`. */
  summary(day: string): DigestSummary | null {
    const { since, until } = dayRange(day);
    const joined = this.users.countJoined(since, until);

    if (joined === 0) return null;

    return {
      day,
      newcomers: this.users.namesJoined(since, until, NAMED),
      joined,
      members: this.users.countJoined('', until),
    };
  }

  /** Sends the day's digest to one user. Called by the queue's `send` jobs. */
  async sendTo(userId: number, summary: DigestSummary) {
    const user = this.users.findById(userId);

    // Unsubscribed (or deleted) between planning and sending.
    if (!user?.digest) return { skipped: 'unsubscribed' };

    const message = digestEmail(user, summary, this.links.url(user.id));

    try {
      // One key per user and day: a retried job sends the same key, so a provider that honors
      // idempotency keys (Resend) delivers the digest once.
      const { id } = await this.mailer.send(message, {
        idempotencyKey: `digest-${summary.day}-${user.id}`,
      });

      return { sent: id };
    } catch (error) {
      // A 4xx (a bad address) won't get better, and a failure that may have been delivered by a
      // provider without idempotency keys must not be sent again: fail the job without retries.
      if (error instanceof MailSendError && (error.permanent || !error.retrySafe))
        throw new UnrecoverableError(error.message);

      throw error;
    }
  }
}
