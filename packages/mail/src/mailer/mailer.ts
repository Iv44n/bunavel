import { MailError } from '../errors/mail.error';
import { MailTransportError } from '../errors/mail-transport.error';
import { MailValidationError } from '../errors/mail-validation.error';
import type { AttemptTracker } from '../interfaces/attempt-tracker.interface';
import type { MailJobData } from '../interfaces/mail-job.interface';
import type { MailMessage } from '../interfaces/mail-message.interface';
import type { MailQueueLink } from '../interfaces/mail-queue-link.interface';
import type { MailerOptions } from '../interfaces/mailer-options.interface';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type { QueueMailOptions, QueuedMail } from '../interfaces/queue-mail-options.interface';
import type { InternalSendOptions, SendOptions } from '../interfaces/send-options.interface';
import type { SendResult } from '../interfaces/send-result.interface';
import type { MailTransport } from '../interfaces/transport.interface';
import { QUEUE } from '../mail.constants';
import { prepareMessage } from '../message/prepare-message';
import { toJobData } from '../queue/to-job-data';
import { sendBatch } from './batch';
import { deliver } from './deliver';
import { sendError } from './fallback';
import { idempotencyKeyOf } from './idempotency';
import { resolveMailerOptions, type Resolved } from './resolve-mailer-options';

/**
 * Sends mail through the configured transports, with validation, React rendering, retries,
 * timeouts and fallback. Inject it (`inject(Mailer)`) after `MailModule.forRoot()`, or
 * construct one directly in a script: `new Mailer({ transport: resend({ apiKey }) })`.
 */
export class Mailer {
  private readonly config: Resolved;
  /** @internal */
  [QUEUE]: MailQueueLink | undefined;

  constructor(options: MailerOptions) {
    this.config = resolveMailerOptions(options);
  }

  /** The transports, in fallback order. */
  get transports(): readonly MailTransport[] {
    return this.config.transports;
  }

  /**
   * Validates and renders a message as transports would receive it, without sending it:
   * for previews and tests. Throws MailValidationError listing every problem.
   */
  async prepare(message: MailMessage): Promise<PreparedMessage> {
    const prepared = await prepareMessage(message, this.config.from, this.config.render);
    const issues = this.config.transports.flatMap((t) => t.validate?.(prepared) ?? []);

    if (issues.length > 0) throw new MailValidationError(issues);

    return prepared;
  }

  /**
   * Sends one message. Resolves once a provider accepted it; rejects with
   * MailValidationError (nothing sent) or MailSendError (every transport failed).
   */
  async send(message: MailMessage, options: SendOptions = {}): Promise<SendResult> {
    options.signal?.throwIfAborted();
    const key = idempotencyKeyOf(options);
    const prepared = await this.prepare(message);

    return deliver(this.config, prepared, key, options);
  }

  /**
   * Sends several messages, using each transport's batch endpoint where it has one (Resend:
   * 100 per request, without attachments; Postmark: 500), and one by one otherwise. Every
   * message is validated before any is sent. Resolves with one result per message, in order;
   * if any message failed, rejects with MailBatchError, whose `results` hold the others.
   */
  sendBatch(messages: readonly MailMessage[], options: SendOptions = {}): Promise<SendResult[]> {
    return sendBatch(this.config, (m) => this.prepare(m), messages, options);
  }

  /**
   * Sends in the background through `@bunavel/queue` (`MailModule.forRoot({ queue })`).
   * React templates are rendered and attachments read now, so the job holds final html, text
   * and base64 attachments (up to `queue.maxAttachmentBytes`), never React elements. A
   * worker sends it with the same retries and fallback; a permanent failure (a 4xx) fails the
   * job without BullMQ retries, and so does an unknown outcome on a transport without
   * idempotency keys (unless `retryUnknown`).
   */
  async queue(message: MailMessage, options: QueueMailOptions = {}): Promise<QueuedMail> {
    const link = this[QUEUE];

    if (!link)
      throw new MailError(
        'mailer.queue() needs a queue: MailModule.forRoot({ ..., queue: {} }) with QueueModule.forRoot() (@bunavel/queue)',
      );

    const idempotencyKey = idempotencyKeyOf(options);
    const prepared = await this.prepare(message);
    const total = prepared.attachments.reduce((n, a) => n + a.content.byteLength, 0);

    if (total > link.maxAttachmentBytes)
      throw new MailValidationError([
        `attachments: ${total} bytes is over the ${link.maxAttachmentBytes}-byte limit for queued mail ` +
          '(MailModule queue.maxAttachmentBytes). Store large files and link to them, or send() directly',
      ]);

    const job = await link.add('send', toJobData(prepared, idempotencyKey), options.jobOptions);

    return { jobId: job.id, idempotencyKey };
  }

  /** @internal Sends a queued message (the built-in processor calls it). */
  async deliverJob(
    data: MailJobData,
    signal?: AbortSignal,
    track?: AttemptTracker,
  ): Promise<SendResult> {
    const prepared = await this.prepare(data.message);
    const options: InternalSendOptions = { ...(signal ? { signal } : {}), track };

    if (data.unknownTransport === undefined || this.config.fallbackOnUnknown)
      return deliver(this.config, prepared, data.idempotencyKey, options);

    // An earlier attempt may have been delivered by that transport: sending through another
    // one now could deliver twice, so this attempt stays on it (and doesn't fall back).
    const from = this.config.transports.findIndex((t) => t.name === data.unknownTransport);
    const earlier = new MailTransportError(
      data.unknownTransport,
      `an earlier attempt${data.unknownAt ? ` at ${new Date(data.unknownAt).toISOString()}` : ''} may have been delivered`,
      { retryable: false, delivery: 'unknown', code: 'earlier_unknown' },
    );

    if (from < 0)
      throw sendError(this.config, [
        new MailTransportError(
          data.unknownTransport,
          `transport '${data.unknownTransport}' that had an unknown outcome is no longer configured; ` +
            'not sending through another transport',
          { retryable: false, delivery: 'unknown', code: 'earlier_unknown' },
        ),
      ]);

    return deliver(this.config, prepared, data.idempotencyKey, options, from, [earlier]);
  }

  /** @internal Whether a failure through another transport may fall back (for the processor). */
  get fallbackOnUnknown(): boolean {
    return this.config.fallbackOnUnknown;
  }

  /** @internal A transport by name. */
  transport(name: string): MailTransport | undefined {
    return this.config.transports.find((t) => t.name === name);
  }

  /** @internal Whether unknown outcomes may be retried on every transport anyway. */
  get retryUnknown(): boolean {
    return this.config.retryUnknown;
  }

  /**
   * @internal The shortest idempotency window of the idempotent transports, in ms
   * (Infinity if none says): a queued retry after it could deliver twice.
   */
  get idempotencyWindow(): number {
    return Math.min(
      ...this.config.transports.map((t) =>
        t.idempotent ? (t.idempotencyWindow ?? Infinity) : Infinity,
      ),
    );
  }

  /** Closes every transport that has a `close()`. */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.config.transports.map(async (t) => t.close?.()));
  }
}
