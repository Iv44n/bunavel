import type { Attachment, MailMessage } from './mail-message.interface';

/** BullMQ job options for `mailer.queue()`, as in `@bunavel/queue` (`JobsOptions`). */
export interface MailJobOptions {
  delay?: number;
  attempts?: number;
  priority?: number;
  jobId?: string;
  backoff?: number | { type: 'fixed' | 'exponential' | (string & {}); delay?: number };
  removeOnComplete?: boolean | number | { age?: number; count?: number };
  removeOnFail?: boolean | number | { age?: number; count?: number };
  [option: string]: unknown;
}

/** What `mailer.queue()` stores in a job: final html/text, base64 attachments. Plain JSON. */
export interface MailJobData {
  readonly v: 1;
  readonly idempotencyKey: string;
  readonly message: MailMessage & { readonly attachments: readonly Attachment[] };
  /** When an earlier attempt of this job ended with an unknown outcome (ms since epoch). */
  readonly unknownAt?: number;
  /** The transport that had it: later attempts stay on it unless `fallbackOnUnknown`. */
  readonly unknownTransport?: string;
}

export interface MailJob {
  id?: string;
  data: MailJobData;
  attemptsMade: number;
  updateData(data: MailJobData): Promise<void>;
}
