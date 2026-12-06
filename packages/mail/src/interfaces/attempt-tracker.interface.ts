import type { MailTransport } from './transport.interface';

/** @internal What the processor learns about a job's attempts, to classify an abort. */
export interface AttemptTracker {
  /** The transport an attempt is in flight on, if any. */
  current?: MailTransport;
  /** The first transport whose attempt ended with an unknown outcome. */
  unknown?: MailTransport;
}
