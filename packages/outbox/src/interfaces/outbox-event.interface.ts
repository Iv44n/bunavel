import type { DeadLetterReason } from '../outbox.types';
import type { OutboxMessage } from './outbox-message.interface';

/**
 * What the relay reports, to `onEvent`, `relay.on()` and the `node:diagnostics_channel`
 * channels `bunavel:outbox:<type>`.
 */
export type OutboxEvent =
  | { type: 'published'; message: OutboxMessage; publisher: string; durationMs: number }
  | {
      type: 'retry-scheduled';
      message: OutboxMessage;
      publisher: string | undefined;
      error: unknown;
      attempt: number;
      delayMs: number;
    }
  | {
      type: 'dead-lettered';
      message: OutboxMessage;
      publisher: string | undefined;
      error: unknown;
      attempt: number;
      reason: DeadLetterReason;
    }
  /** Another relay took the message over (this lease expired): it may be published twice. */
  | { type: 'lease-lost'; message: OutboxMessage };
