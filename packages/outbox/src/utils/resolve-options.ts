import { appLogger } from '@bunavel/core/internal';
import type { OutboxModuleOptions } from '../interfaces/outbox-module-options.interface';
import type { ResolvedOutboxOptions } from '../interfaces/resolved-outbox-options.interface';
import {
  DEFAULT_INBOX_TABLE,
  DEFAULT_TABLE,
  defaultLogger,
  LOCAL_PUBLISHER,
  MAX_TIMER_MS,
} from '../outbox.constants';
import { isPublisherInput } from '../publishers/publisher-router';
import { backoffOf } from './backoff';
import { checkTableName } from './table-names';
import { toCount, toMs } from './to-ms';

/** Validate the options and apply defaults, so a bad option fails where forRoot() is called. */
export function resolveOptions(options: OutboxModuleOptions): ResolvedOutboxOptions {
  if (typeof options !== 'object' || options === null)
    throw new TypeError('OutboxModule: options must be an object');

  const table = options.table ?? DEFAULT_TABLE;
  const inboxTable = options.inboxTable ?? DEFAULT_INBOX_TABLE;

  checkTableName('table', table);
  checkTableName('inboxTable', inboxTable);

  const publishers = { ...options.publishers };

  for (const [name, input] of Object.entries(publishers)) {
    if (name === LOCAL_PUBLISHER)
      throw new Error(
        `OutboxModule: the publisher name "${LOCAL_PUBLISHER}" is reserved for @OnOutboxMessage handlers`,
      );

    if (!isPublisherInput(input))
      throw new TypeError(
        `OutboxModule: publisher "${name}" must be a function, an object with publish(), or a factory such as queuePublisher()`,
      );
  }

  if (options.route !== undefined && typeof options.route !== 'function')
    throw new TypeError('OutboxModule: route must be a function (message) => publisher name');

  const r = options.relay ?? {};
  const lease = toMs(r.lease ?? '30s', 'OutboxModule relay.lease');
  const publishTimeout =
    r.publishTimeout === undefined
      ? Math.max(1, Math.floor(lease / 3))
      : toMs(r.publishTimeout, 'OutboxModule relay.publishTimeout');

  // The headroom covers the claim and the write after a publish; the relay starts no
  // publish that could run past its lease (see BatchRunner).
  if (publishTimeout > lease * 0.8)
    throw new RangeError(
      `OutboxModule: relay.publishTimeout (${publishTimeout}ms) must be at most 80% of relay.lease (${lease}ms), or another relay takes the message over mid-publish`,
    );

  const pollInterval = toMs(r.pollInterval ?? '1s', 'OutboxModule relay.pollInterval');

  if (pollInterval > MAX_TIMER_MS || lease > MAX_TIMER_MS)
    throw new RangeError(
      'OutboxModule: relay.pollInterval and relay.lease must be at most 2^31-1 ms',
    );

  const leader =
    r.leader === undefined || r.leader === false
      ? undefined
      : r.leader === true
        ? `outbox-relay:${table}`
        : r.leader;

  if (leader !== undefined && (typeof leader !== 'string' || leader === ''))
    throw new TypeError('OutboxModule: relay.leader must be true or a non-empty lock key');

  const channel = r.channel ?? `${table.split('.').at(-1)!}_ready`;

  if (typeof channel !== 'string' || channel === '' || Buffer.byteLength(channel) > 63)
    throw new TypeError(
      'OutboxModule: relay.channel must be a non-empty string of at most 63 bytes',
    );

  const retry = options.retry ?? {};
  const attempts =
    retry.attempts === false ? 1 : toCount(retry.attempts, 'OutboxModule retry.attempts', 20);

  if (retry.retryIf !== undefined && typeof retry.retryIf !== 'function')
    throw new TypeError('OutboxModule: retry.retryIf must be a function');

  const ret = options.retention ?? {};
  const published =
    ret.published === 0 ? 0 : toMs(ret.published ?? '1d', 'OutboxModule retention.published');
  const inbox =
    ret.inbox === undefined || ret.inbox === false
      ? undefined
      : toMs(ret.inbox, 'OutboxModule retention.inbox');

  return Object.freeze({
    sql: options.sql,
    connection: options.connection,
    table,
    inboxTable,
    defaultTables: options.table === undefined && options.inboxTable === undefined,
    ensureSchema: options.ensureSchema ?? process.env.NODE_ENV !== 'production',
    publishers: Object.freeze(publishers),
    route: options.route,
    relay: Object.freeze({
      enabled: r.enabled ?? true,
      pollInterval,
      batchSize: toCount(r.batchSize, 'OutboxModule relay.batchSize', 100),
      concurrency: toCount(r.concurrency, 'OutboxModule relay.concurrency', 10),
      lease,
      publishTimeout,
      listen: r.listen,
      channel,
      leader,
      shutdownTimeout: toMs(r.shutdownTimeout ?? '10s', 'OutboxModule relay.shutdownTimeout', true),
    }),
    retry: Object.freeze({ attempts, backoff: backoffOf(retry.backoff), retryIf: retry.retryIf }),
    retention: Object.freeze({
      published,
      inbox,
      interval: toMs(ret.interval ?? '5m', 'OutboxModule retention.interval'),
      batch: toCount(ret.batch, 'OutboxModule retention.batch', 1000),
    }),
    onEvent: options.onEvent,
    logger: options.logger ?? appLogger('bunavel:outbox', defaultLogger),
  });
}
