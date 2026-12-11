import type {
  MailQueueOptions,
  ResolvedMailQueue,
} from '../interfaces/mail-queue-options.interface';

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
