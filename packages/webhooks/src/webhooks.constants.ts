import { InjectionToken } from '@bunavel/core';
import type { ResolvedWebhooksOptions } from './interfaces/resolved-options.interface';
import type { WebhooksLogger } from './interfaces/logger.interface';
import type { WebhookStore } from './interfaces/store.interface';

export const WEBHOOKS_OPTIONS = new InjectionToken<ResolvedWebhooksOptions>('WEBHOOKS_OPTIONS');

/** The store every webhooks service reads and writes. */
export const WEBHOOK_STORE = new InjectionToken<WebhookStore>('WEBHOOK_STORE');

/** The outbox topic `Webhooks.dispatch()` writes, unless `outbox.topic` says otherwise. */
export const DEFAULT_TOPIC = 'bunavel.webhooks.dispatch';

/** The `@OnOutboxMessage` consumer of the fan-out (its inbox name). */
export const FANOUT_CONSUMER = 'bunavel.webhooks.fanout';

/** Prefix of the `node:diagnostics_channel` channels webhook events go to. */
export const CHANNEL_PREFIX = 'bunavel:webhooks:';

/** Prefix of the `@bunavel/events` event names, when EventsModule is registered. */
export const EVENT_PREFIX = 'webhooks.';

/** setTimeout's limit. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Longest id the inbox stores; longer incoming ids are hashed to fit. */
export const MAX_INBOX_ID = 64;

export const defaultLogger: WebhooksLogger = {
  debug: (m) => console.debug(`[bunavel:webhooks] ${m}`),
  info: (m) => console.info(`[bunavel:webhooks] ${m}`),
  warn: (m, e) =>
    e === undefined
      ? console.warn(`[bunavel:webhooks] ${m}`)
      : console.warn(`[bunavel:webhooks] ${m}`, e),
  error: (m, e) => console.error(`[bunavel:webhooks] ${m}`, e),
};
