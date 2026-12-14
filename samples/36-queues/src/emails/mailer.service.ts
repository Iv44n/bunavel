import { Injectable } from 'bunavel';
import type { SentEmail } from './interfaces/sent-email.interface';

/** The server refused the address for good: retrying won't help. */
export class PermanentDeliveryError extends Error {}

/**
 * Stands in for an SMTP server. Addresses with `flaky` in them are refused on the first two tries
 * (a transient error), and addresses at `bounce.test` are refused for good.
 */
@Injectable()
export class MailerService {
  readonly sent: SentEmail[] = [];
  private readonly tries = new Map<string, number>();
  private nextId = 1;

  async send(to: string, subject: string): Promise<SentEmail> {
    const key = `${to} ${subject}`;
    const attempt = (this.tries.get(key) ?? 0) + 1;

    this.tries.set(key, attempt);
    await Bun.sleep(10);

    if (to.endsWith('@bounce.test')) throw new PermanentDeliveryError(`550 no such user: ${to}`);

    if (to.includes('flaky') && attempt <= 2) throw new Error('421 try again later');

    const email = { messageId: `msg-${this.nextId++}`, to, subject, attempt };

    this.sent.push(email);

    return email;
  }
}
