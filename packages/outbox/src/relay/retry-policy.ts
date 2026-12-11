import { NonRetryableMessageError } from '../errors';
import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { ResolvedOutboxOptions } from '../interfaces/resolved-outbox-options.interface';
import type { DeadLetterReason } from '../outbox.types';

export interface RetryDecision {
  dead: boolean;
  reason: DeadLetterReason | undefined;
  delayMs: number;
}

/**
 * What a failed attempt leads to: dead-lettered as `rejected` (NonRetryableMessageError,
 * or retryIf said no), dead-lettered as `exhausted` (it was the last attempt), or a retry
 * after the backoff for this attempt.
 */
export function decideRetry(
  retry: ResolvedOutboxOptions['retry'],
  message: OutboxMessage,
  error: unknown,
  logger: ResolvedOutboxOptions['logger'],
): RetryDecision {
  if (error instanceof NonRetryableMessageError)
    return { dead: true, reason: 'rejected', delayMs: 0 };

  if (retry.retryIf) {
    let again = true;

    try {
      again = retry.retryIf(error, message.attempt, message) !== false;
    } catch (thrown) {
      logger.warn(`retryIf threw for message ${message.id}; retrying it`, thrown);
    }

    if (!again) return { dead: true, reason: 'rejected', delayMs: 0 };
  }

  if (message.attempt >= retry.attempts) return { dead: true, reason: 'exhausted', delayMs: 0 };

  let delayMs = 0;

  try {
    delayMs = Math.max(0, Math.round(retry.backoff(message.attempt, error)));
  } catch (thrown) {
    logger.warn(`retry backoff threw for message ${message.id}; retrying at once`, thrown);
  }

  return { dead: false, reason: undefined, delayMs: Number.isFinite(delayMs) ? delayMs : 0 };
}
