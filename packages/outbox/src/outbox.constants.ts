import { InjectionToken } from '@bunavel/core';
import type { OutboxLogger } from './interfaces/outbox-logger.interface';
import type { ResolvedOutboxOptions } from './interfaces/resolved-outbox-options.interface';

export const OUTBOX_OPTIONS = new InjectionToken<ResolvedOutboxOptions>('OUTBOX_OPTIONS');

/** Default table names: prefixed, so they never clash with an app's own tables. */
export const DEFAULT_TABLE = 'bunavel_outbox_messages';
export const DEFAULT_INBOX_TABLE = 'bunavel_outbox_inbox';

/** Class metadata key of the `@OnOutboxMessage` handlers. */
export const HANDLERS = Symbol.for('bunavel:outbox:handlers');

/** The built-in publisher that runs `@OnOutboxMessage` handlers. Reserved. */
export const LOCAL_PUBLISHER = 'local';

/** setTimeout's limit; longer delays would fire at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Longest message id, key, topic and consumer name the schema stores. */
export const MAX_ID_LENGTH = 64;
export const MAX_NAME_LENGTH = 191;

/** Prefix of the `node:diagnostics_channel` channels relay events go to. */
export const CHANNEL_PREFIX = 'bunavel:outbox:';

export const defaultLogger: OutboxLogger = {
  debug: (m) => console.debug(`[bunavel:outbox] ${m}`),
  warn: (m, e) =>
    e === undefined
      ? console.warn(`[bunavel:outbox] ${m}`)
      : console.warn(`[bunavel:outbox] ${m}`, e),
  error: (m, e) => console.error(`[bunavel:outbox] ${m}`, e),
};
