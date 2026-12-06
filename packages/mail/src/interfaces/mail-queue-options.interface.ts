import type { MailJobOptions } from './mail-job.interface';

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
