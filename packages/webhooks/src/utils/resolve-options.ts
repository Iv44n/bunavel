import { parseEncryptionKey } from '../crypto/secret-box';
import { WebhooksConfigError } from '../errors';
import { resolveReceivers } from '../incoming/resolve-receivers';
import type { WebhooksModuleOptions } from '../interfaces/module-options.interface';
import type { ResolvedWebhooksOptions } from '../interfaces/resolved-options.interface';
import type { WebhookStore } from '../interfaces/store.interface';
import { cidrs } from '../security/ip';
import { DEFAULT_TOPIC, defaultLogger, MAX_TIMER_MS } from '../webhooks.constants';
import { toCount, toMs } from './to-ms';

const TYPE = /^[A-Za-z0-9_.:-]{1,191}$/;

function isStore(value: unknown): value is WebhookStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as WebhookStore).claimDeliveries === 'function' &&
    typeof (value as WebhookStore).insertEndpoint === 'function'
  );
}

/** Validate the options and apply defaults, so a bad option fails where forRoot() runs. */
export function resolveOptions(options: WebhooksModuleOptions): ResolvedWebhooksOptions {
  if (typeof options !== 'object' || options === null)
    throw new WebhooksConfigError('WebhooksModule: options must be an object');

  const types = options.eventTypes ?? [];

  for (const t of types)
    if (typeof t !== 'string' || !TYPE.test(t) || t === '*')
      throw new WebhooksConfigError(
        `WebhooksModule: eventTypes must be names of letters, digits and _ . : - (got ${String(t)})`,
      );

  const store: ResolvedWebhooksOptions['store'] =
    options.store === undefined
      ? { kind: 'memory' }
      : isStore(options.store)
        ? { kind: 'custom', store: options.store }
        : { kind: 'sql', options: options.store };
  const inMemory =
    store.kind === 'memory' || (store.kind === 'custom' && store.store.inMemory === true);
  // A receive-only service keeps nothing in the webhook store: incoming deduplication lives
  // in the outbox inbox (OutboxModule's database), which WebhookVerifier requires at boot.
  const outgoing = options.outgoing ?? true;

  if (
    outgoing &&
    inMemory &&
    process.env.NODE_ENV === 'production' &&
    !options.allowInMemoryStorage
  )
    throw new WebhooksConfigError(
      'WebhooksModule: no store in production would keep endpoints and deliveries in memory (lost on restart, not shared). ' +
        'Pass store: { sql } (Postgres, MySQL or SQLite), or set allowInMemoryStorage: true',
    );

  const topic = options.outbox?.topic ?? DEFAULT_TOPIC;

  if (typeof topic !== 'string' || topic === '' || topic.length > 191)
    throw new WebhooksConfigError(
      'WebhooksModule: outbox.topic must be a string of 1 to 191 characters',
    );

  const r = options.retry ?? {};
  const b = r.backoff ?? {};
  const factor = b.factor ?? 3;

  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)
    throw new WebhooksConfigError(
      `WebhooksModule: retry.backoff.factor must be >= 1, got ${String(factor)}`,
    );

  if (r.retryIf !== undefined && typeof r.retryIf !== 'function')
    throw new WebhooksConfigError('WebhooksModule: retry.retryIf must be a function');

  const d = options.delivery ?? {};
  const w = options.worker ?? {};
  const timeout = toMs(d.timeout ?? '15s', 'WebhooksModule delivery.timeout');
  const lease = toMs(w.lease ?? '1m', 'WebhooksModule worker.lease');

  // Headroom for the claim and the result write, so a slow attempt can't outlive its lease
  // and be sent again by another worker while it's still running.
  if (timeout > lease * 0.8)
    throw new WebhooksConfigError(
      `WebhooksModule: delivery.timeout (${timeout}ms) must be at most 80% of worker.lease (${lease}ms)`,
    );

  const pollInterval = toMs(w.pollInterval ?? '1s', 'WebhooksModule worker.pollInterval');

  if (pollInterval > MAX_TIMER_MS || lease > MAX_TIMER_MS)
    throw new WebhooksConfigError(
      'WebhooksModule: worker.pollInterval and worker.lease must be at most 2^31-1 ms',
    );

  const allowedAddresses = d.allowedAddresses ?? [];

  try {
    cidrs(allowedAddresses);
  } catch (error) {
    throw new WebhooksConfigError(
      `WebhooksModule delivery.allowedAddresses: ${(error as Error).message}`,
    );
  }

  const keys = options.encryption?.keys ?? [];

  if (options.encryption !== undefined && keys.length === 0)
    throw new WebhooksConfigError('WebhooksModule: encryption.keys must list at least one key');

  keys.forEach((k, i) => parseEncryptionKey(k, i));

  if (options.transport !== undefined && typeof options.transport?.send !== 'function')
    throw new WebhooksConfigError('WebhooksModule: transport must have send(request, options)');

  return Object.freeze({
    eventTypes: new Set(types),
    store,
    topic,
    outgoing,
    retry: Object.freeze({
      attempts: toCount(r.attempts, 'WebhooksModule retry.attempts', 13),
      delay: toMs(b.delay ?? '10s', 'WebhooksModule retry.backoff.delay', true),
      factor,
      maxDelay: toMs(b.maxDelay ?? '8h', 'WebhooksModule retry.backoff.maxDelay', true),
      retryIf: r.retryIf,
    }),
    disableEndpointAfter:
      options.disableEndpointAfter === false
        ? undefined
        : toMs(options.disableEndpointAfter ?? '5d', 'WebhooksModule disableEndpointAfter'),
    secretRotationOverlap: toMs(
      options.secretRotationOverlap ?? '24h',
      'WebhooksModule secretRotationOverlap',
      true,
    ),
    encryptionKeys: Object.freeze([...keys]),
    delivery: Object.freeze({
      timeout,
      allowHttp: d.allowHttp ?? false,
      allowPrivateNetworks: d.allowPrivateNetworks ?? false,
      allowedAddresses: Object.freeze([...allowedAddresses]),
      maxResponseSize: d.maxResponseSize ?? 4096,
      userAgent: d.userAgent ?? 'bunavel-webhooks/1',
      maxPayloadSize: toCount(
        d.maxPayloadSize,
        'WebhooksModule delivery.maxPayloadSize',
        256 * 1024,
      ),
    }),
    worker: Object.freeze({
      enabled: w.enabled ?? true,
      pollInterval,
      batchSize: toCount(w.batchSize, 'WebhooksModule worker.batchSize', 50),
      concurrency: toCount(w.concurrency, 'WebhooksModule worker.concurrency', 10),
      lease,
      shutdownTimeout: toMs(
        w.shutdownTimeout ?? '10s',
        'WebhooksModule worker.shutdownTimeout',
        true,
      ),
    }),
    transport: options.transport,
    receivers: resolveReceivers(options.receivers),
    onEvent: options.onEvent,
    logger: options.logger ?? defaultLogger,
  });
}
