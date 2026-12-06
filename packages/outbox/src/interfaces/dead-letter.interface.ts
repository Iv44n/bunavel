import type { DeadLetterReason } from '../outbox.types';
import type { OutboxMessage } from './outbox-message.interface';

export interface OutboxDeadLetter extends OutboxMessage {
  /** Attempts made before it was dead-lettered. */
  readonly attempts: number;
  readonly lastError: string | undefined;
  readonly reason: DeadLetterReason;
  readonly failedAt: Date;
}

export interface DeadLetterQuery {
  topic?: string;
  key?: string;
  /** Default 50, newest first. */
  limit?: number;
  offset?: number;
}

/** Which dead letters `requeue()` / `purge()` act on. An empty filter is refused; `all: true` means all. */
export interface DeadLetterFilter {
  ids?: string[];
  topic?: string;
  key?: string;
  failedBefore?: Date;
  all?: true;
}

export type DeadLetterTarget = string | string[] | DeadLetterFilter;
