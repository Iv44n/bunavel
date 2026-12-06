import type { Token } from '@bunavel/core';
import type { OutboxMessage } from './outbox-message.interface';

/** What a publisher gets with each message. */
export interface OutboxPublishContext {
  /** Aborts when `relay.publishTimeout` passes, or shutdown gives up waiting. Pass it on. */
  readonly signal: AbortSignal;
}

/**
 * Sends a message on. Resolving means accepted (the row is marked published); throwing
 * means retry, or dead-letter for `NonRetryableMessageError`. Must be idempotent by
 * `message.id`: a relay that crashes after publishing publishes again.
 */
export interface OutboxPublisher {
  publish(message: OutboxMessage, context: OutboxPublishContext): unknown;
}

/** A plain function publisher. */
export type OutboxPublishFunction = (
  message: OutboxMessage,
  context: OutboxPublishContext,
) => unknown;

/**
 * Builds a publisher at boot from the app's providers. The built-in factories import their
 * peer package (`@bunavel/queue`, `/inngest`, `/events`) here, so an app installs only the
 * one it uses.
 */
export interface OutboxPublisherFactory {
  readonly kind: string;
  create(
    resolve: <T>(token: Token<T>) => T | undefined,
  ): OutboxPublisher | Promise<OutboxPublisher>;
}

/** Anything `publishers` takes for one name. */
export type OutboxPublisherInput = OutboxPublisher | OutboxPublisherFactory | OutboxPublishFunction;
