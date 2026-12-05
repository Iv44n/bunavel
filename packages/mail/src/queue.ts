import {
  inject,
  InjectionToken,
  Module,
  type Class,
  type DynamicModule,
  type StandardSchemaV1,
  type Token,
} from '@bunavel/core';
import { MailError, MailSendError, MailValidationError } from './errors';
import {
  Mailer,
  type AttemptTracker,
  type MailJobData,
  type MailJobOptions,
  type MailQueueLink,
} from './mailer';
import { checkMessage } from './message';

export interface MailQueueOptions {
  /** Queue name. Default `'mail'`. */
  name?: string;
  /** `QueueModule.forRoot({ configKey })` config to use. Default: the default config. */
  configKey?: string;
  /**
   * Default options of mail jobs, merged over these defaults: `attempts: 5`, exponential
   * backoff from 30 s, `removeOnComplete: { count: 1000 }`, `removeOnFail: { count: 5000 }`.
   * Each attempt already retries quickly (`retries`); job attempts cover longer outages.
   */
  defaultJobOptions?: MailJobOptions;
  /** BullMQ worker options of the built-in processor (`concurrency`, `limiter`...). */
  processor?: Record<string, unknown>;
  /**
   * Largest total size of a queued message's attachments, in bytes, before base64. They are
   * stored in the job (in Redis), so keep this small. Default 1 MiB (1_048_576).
   */
  maxAttachmentBytes?: number;
}

export interface ResolvedMailQueue {
  name: string;
  configKey: string | undefined;
  defaultJobOptions: MailJobOptions;
  processor: Record<string, unknown>;
  maxAttachmentBytes: number;
}

export function resolveQueueOptions(options: MailQueueOptions | true): ResolvedMailQueue {
  const o: MailQueueOptions = options === true ? {} : options;
  if (typeof o !== 'object' || o === null)
    throw new TypeError('MailModule: queue must be an object (e.g. queue: {}) or true');
  const name = o.name ?? 'mail';
  if (typeof name !== 'string' || name === '' || name.includes(':'))
    throw new TypeError(
      `MailModule: queue.name must be a non-empty string without ':', got ${String(name)}`,
    );
  const max = o.maxAttachmentBytes ?? 1_048_576;
  if (typeof max !== 'number' || Number.isNaN(max) || max < 0)
    throw new TypeError(
      `MailModule: queue.maxAttachmentBytes must be a number >= 0, got ${String(max)}`,
    );
  return {
    name,
    configKey: o.configKey,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
      ...o.defaultJobOptions,
    },
    processor: { ...o.processor },
    maxAttachmentBytes: max,
  };
}

interface MailJob {
  id?: string;
  data: MailJobData;
  attemptsMade: number;
  updateData(data: MailJobData): Promise<void>;
}

/**
 * Retries after an unknown outcome stop this long before the provider forgets the
 * idempotency key: a tenth of its window, at most an hour.
 */
function windowMargin(window: number): number {
  return Math.min(60 * 60 * 1000, window / 10);
}

/** @internal Token of the queue link the Mailer uses; provided by the module below. */
export const MAIL_QUEUE = new InjectionToken<MailQueueLink>('MAIL_QUEUE');

/**
 * The part of `@bunavel/queue` used here, typed locally: it is an optional peer, so this
 * file must typecheck without it.
 */
interface QueueApi {
  Processor(
    queue: string,
    options?: Record<string, unknown>,
  ): (target: Class, ctx: ClassDecoratorContext) => void;
  Process(
    name: string,
  ): (value: (...args: never[]) => unknown, ctx: ClassMethodDecoratorContext) => void;
  QueueModule: {
    registerQueue(options: {
      name: string;
      jobs: Record<string, StandardSchemaV1>;
      configKey?: string;
      defaultJobOptions?: MailJobOptions;
    }): DynamicModule;
  };
  UnrecoverableError: new (message: string) => Error;
  queueToken(name: string): Token;
}

/** Validates job data in the worker, so a malformed job fails at once (no retries). */
const mailJobSchema: StandardSchemaV1<MailJobData> = {
  '~standard': {
    version: 1,
    vendor: 'bunavel-mail',
    validate(value) {
      const data = value as Partial<MailJobData> | null;
      if (typeof data !== 'object' || data === null || data.v !== 1)
        return { issues: [{ message: 'not a @bunavel/mail job (expected { v: 1, ... })' }] };
      if (
        (data.unknownAt !== undefined && typeof data.unknownAt !== 'number') ||
        (data.unknownTransport !== undefined && typeof data.unknownTransport !== 'string')
      )
        return { issues: [{ message: 'unknownAt / unknownTransport: wrong type' }] };
      if (
        typeof data.idempotencyKey !== 'string' ||
        !/^[\x21-\x7e]{1,200}$/.test(data.idempotencyKey)
      )
        return {
          issues: [
            {
              message: 'idempotencyKey: 1 to 200 visible ASCII characters',
              path: ['idempotencyKey'],
            },
          ],
        };
      try {
        checkMessage(data.message, undefined);
      } catch (error) {
        if (!(error instanceof MailValidationError)) throw error;
        return { issues: error.issues.map((message) => ({ message, path: ['message'] })) };
      }
      return { value: data as MailJobData };
    },
  },
};

@Module({})
class MailQueueModule {}

/**
 * The queue part of MailModule: registers the queue with QueueModule and a processor that
 * sends its jobs. `@bunavel/queue` is imported only here, and only when `queue` is set.
 */
export async function mailQueueModule(options: ResolvedMailQueue): Promise<DynamicModule> {
  let q: QueueApi;
  try {
    // @ts-ignore optional peer dependency
    q = (await import('@bunavel/queue')) as unknown as QueueApi;
  } catch (error) {
    throw new MailError(
      'MailModule: `queue` needs @bunavel/queue (bun add @bunavel/queue), plus QueueModule.forRoot() in your app',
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
