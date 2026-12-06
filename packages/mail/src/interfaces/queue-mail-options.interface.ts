import type { MailJobOptions } from './mail-job.interface';

export interface QueueMailOptions {
  jobOptions?: MailJobOptions;
  /** Kept in the job, so its retries reuse it. Default: a random UUID. */
  idempotencyKey?: string;
}

export interface QueuedMail {
  /** The BullMQ job id. */
  readonly jobId: string | undefined;
  readonly idempotencyKey: string;
}
