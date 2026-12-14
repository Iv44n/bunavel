import { inject, Module, type DynamicModule } from '@bunavel/core';
import { MailError } from '../errors/mail.error';
import { MailSendError } from '../errors/mail-send.error';
import { MailValidationError } from '../errors/mail-validation.error';
import type { AttemptTracker } from '../interfaces/attempt-tracker.interface';
import type { MailJob } from '../interfaces/mail-job.interface';
import type { MailQueueLink } from '../interfaces/mail-queue-link.interface';
import type { ResolvedMailQueue } from '../interfaces/mail-queue-options.interface';
import type { QueueApi } from '../interfaces/queue-api.interface';
import { MAIL_QUEUE } from '../mail.constants';
import { Mailer } from '../mailer/mailer';
import { windowMargin } from '../utils/window-margin';
import { mailJobSchema } from './mail-job.schema';

@Module({})
class MailQueueModule {}

/**
 * The queue part of MailModule: registers the queue with QueueModule and a processor that
 * sends its jobs. `@bunavel/queue` is imported only here, and only when `queue` is set.
 */
export async function mailQueueModule(options: ResolvedMailQueue): Promise<DynamicModule> {
  let q: QueueApi;

  try {
    // `as string`: TypeScript doesn't follow it into a package that may be missing its own
    // peers (bun check would type-check them); Bun still bundles the literal.
    q = (await import('@bunavel/queue' as string)) as unknown as QueueApi;
  } catch (error) {
    throw new MailError(
      'MailModule: `queue` needs @bunavel/queue with bullmq and ioredis (bun add bullmq ioredis), ' +
        'plus QueueModule.forRoot() in your app',
      { cause: error },
    );
  }

  const { Processor, Process, QueueModule, UnrecoverableError, queueToken } = q;

  @Processor(options.name, options.processor)
  class MailQueueProcessor {
    private readonly mailer = inject(Mailer);

    @Process('send')
    async send(job: MailJob, _token?: string, signal?: AbortSignal) {
      const data = job.data;
      const mailer = this.mailer;

      // An earlier attempt may have been delivered: retry only while the provider still
      // remembers the idempotency key (Resend: 24 hours), or a retry could deliver twice.
      if (data.unknownAt !== undefined && !mailer.retryUnknown) {
        const t =
          data.unknownTransport === undefined ? undefined : mailer.transport(data.unknownTransport);
        const window = t?.idempotent ? (t.idempotencyWindow ?? Infinity) : mailer.idempotencyWindow;

        if (Date.now() - data.unknownAt > window - windowMargin(window))
          throw new UnrecoverableError(
            `Mail delivery unknown: an attempt at ${new Date(data.unknownAt).toISOString()}` +
              `${data.unknownTransport ? ` (${data.unknownTransport})` : ''} may have been delivered, ` +
              "and the provider's idempotency key has expired since, so it is not retried (it could arrive twice). " +
              'Use shorter job backoffs, or set retryUnknown: true to retry anyway',
          );
      }

      // Kept in the job's data (not failedReason, which job.retry() clears and other errors
      // overwrite), so every later attempt knows.
      // Never throws: a failed write (job removed, Redis down) must not replace the decision
      // below, or a job meant to fail for good would be retried.
      const recordUnknown = async (transport: string) => {
        if (data.unknownAt !== undefined) return;

        try {
          await job.updateData({ ...data, unknownAt: Date.now(), unknownTransport: transport });
        } catch (error) {
          console.warn(
            `[bunavel:mail] could not record the unknown outcome of job ${job.id} (${transport}) in its data`,
            error,
          );
        }
      };

      const track: AttemptTracker = {};

      try {
        const result = await mailer.deliverJob(data, signal, track);

        return { id: result.id, transport: result.transport };
      } catch (error) {
        if (error instanceof MailValidationError) throw new UnrecoverableError(error.message);

        if (!(error instanceof MailSendError)) {
          // Aborted (worker closing, job cancelled) mid-request: the provider may have it.
          const t = signal?.aborted ? (track.current ?? track.unknown) : track.unknown;

          if (t) {
            await recordUnknown(t.name);

            if (!t.idempotent && !mailer.retryUnknown)
              throw new UnrecoverableError(
                `Mail delivery unknown (aborted during a ${t.name} request), not retried so it can't arrive twice ` +
                  `(set retryUnknown: true to retry): ${error instanceof Error ? error.message : String(error)}`,
              );
          }

          throw error;
        }

        // A provider's 4xx won't change on retry: fail the job now.
        if (error.permanent) throw new UnrecoverableError(error.message);

        // It may have gone out through a provider that can't deduplicate: a BullMQ retry
        // could deliver it twice, so the job fails, saying so, instead.
        if (!error.retrySafe)
          throw new UnrecoverableError(
            `Mail delivery unknown, not retried so it can't arrive twice (set retryUnknown: true to retry): ${error.message}`,
          );

        const unknown = error.failures.find((f) => f.delivery === 'unknown');

        if (unknown) await recordUnknown(unknown.transport);

        throw error;
      }
    }
  }

  const token = queueToken(options.name);

  return {
    module: MailQueueModule,
    imports: [
      QueueModule.registerQueue({
        name: options.name,
        jobs: { send: mailJobSchema },
        ...(options.configKey === undefined ? {} : { configKey: options.configKey }),
        defaultJobOptions: options.defaultJobOptions,
      }),
    ],
    providers: [
      MailQueueProcessor,
      {
        provide: MAIL_QUEUE,
        inject: [token],
        useFactory: (queue: { add: MailQueueLink['add'] }): MailQueueLink => ({
          name: options.name,
          maxAttachmentBytes: options.maxAttachmentBytes,
          add: (name, data, opts) => queue.add(name, data, opts),
        }),
      },
    ],
    exports: [MAIL_QUEUE],
  };
}
