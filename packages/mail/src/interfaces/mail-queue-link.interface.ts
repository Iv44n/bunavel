import type { MailJobData, MailJobOptions } from './mail-job.interface';

/** @internal How the Mailer reaches its queue, set by MailModule. */
export interface MailQueueLink {
  readonly name: string;
  readonly maxAttachmentBytes: number;
  add(name: 'send', data: MailJobData, opts?: MailJobOptions): Promise<{ id?: string }>;
}
