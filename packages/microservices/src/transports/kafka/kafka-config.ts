import type {
  KafkaClientConfig,
  KafkaConsumerConfig,
  KafkaProducerConfig,
  KafkaRetryConfig,
  KafkaTransportOptions,
} from '../../interfaces/kafka-options.interface';
import {
  KAFKA_COMPRESSION,
  KAFKA_DEFAULT_BROKER,
  KAFKA_DEFAULT_MAX_BYTES,
  KAFKA_DEFAULT_CLIENT,
  KAFKA_DEFAULT_GROUP,
  KAFKA_DEFAULT_PRODUCER_INFLIGHTS,
} from './kafka.constants';

/*
 * The transport's options mapped onto @platformatic/kafka's. Keys of
 * `client`, `consumer` and `producer` the mapping doesn't know are passed through as
 * platformatic options, so anything platformatic has (`maxInflights`, `metrics`...) is reachable.
 */

// No platformatic equivalent: dropped, with a warning.
const DROPPED_CLIENT_KEYS = [
  'logLevel',
  'logCreator',
  'socketFactory',
  'enforceRequestTimeout',
  'authenticationTimeout',
  'reauthenticationThreshold',
];
const DROPPED_KEYS = ['maxInFlightRequests', 'transactionTimeout'];
const CLIENT_KEYS = new Set([
  'brokers',
  'clientId',
  'ssl',
  'sasl',
  'connectionTimeout',
  'requestTimeout',
  'retry',
  ...DROPPED_CLIENT_KEYS,
]);
const CONSUMER_KEYS = new Set([
  'groupId',
  'metadataMaxAge',
  'allowAutoTopicCreation',
  'maxWaitTimeInMs',
  'readUncommitted',
  'rackId',
  'retry',
  'partitionAssigners',
  'maxInFlightRequests',
]);
const PRODUCER_KEYS = new Set([
  'metadataMaxAge',
  'allowAutoTopicCreation',
  'retry',
  'createPartitioner',
  'maxInFlightRequests',
  'transactionTimeout',
  'transactionalId',
]);

function rest(config: object | undefined, known: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(config ?? {})) if (!known.has(key)) out[key] = value;

  return out;
}

/** `host:port` list: the option, else KAFKA_BROKERS (comma-separated), else localhost:9092. */
export function brokersOf(client: KafkaClientConfig | undefined): string[] {
  const brokers = client?.brokers ?? process.env.KAFKA_BROKERS ?? KAFKA_DEFAULT_BROKER;
  const list = Array.isArray(brokers) ? brokers : brokers.split(',');

  return list.map((b) => b.trim()).filter(Boolean);
}

export function clientIdOf(options: KafkaTransportOptions, postfix: string): string {
  return (options.client?.clientId || KAFKA_DEFAULT_CLIENT) + (options.postfixId ?? postfix);
}

export function groupIdOf(options: KafkaTransportOptions, postfix: string): string {
  return (options.consumer?.groupId || KAFKA_DEFAULT_GROUP) + (options.postfixId ?? postfix);
}

/** The backoff (initialRetryTime × multiplier^attempt, capped) as a retryDelay. */
function retryOptions(retry: KafkaRetryConfig | undefined, forever: boolean) {
  const out: Record<string, unknown> = {};

  if (retry?.retries !== undefined) out.retries = retry.retries;
  else if (forever) out.retries = true;

  if (retry && (retry.initialRetryTime !== undefined || retry.maxRetryTime !== undefined)) {
    const initial = retry.initialRetryTime ?? 300;
    const max = retry.maxRetryTime ?? 30_000;
    const multiplier = retry.multiplier ?? 2;

    out.retryDelay = (_c: unknown, _op: string, attempt: number) =>
      Math.min(max, initial * multiplier ** Math.max(0, attempt - 1));
  }

  return out;
}

/** Options every platformatic client of this transport gets (connection, auth, retries). */
/** The connection options every platformatic client takes (an Admin takes only these). */
export function baseOptions(
  options: KafkaTransportOptions,
  clientId: string,
  forever: boolean,
): Record<string, unknown> {
  const c = options.client ?? {};
  const out: Record<string, unknown> = {
    clientId,
    bootstrapBrokers: brokersOf(c),
    ...retryOptions(c.retry, forever),
  };

  if (c.connectionTimeout !== undefined) out.connectTimeout = c.connectionTimeout;

  if (c.requestTimeout !== undefined) out.requestTimeout = c.requestTimeout;

  if (c.ssl) out.tls = c.ssl === true ? {} : c.ssl;

  if (c.sasl) out.sasl = { ...c.sasl, mechanism: String(c.sasl.mechanism).toUpperCase() };

  return { ...rest(c, CLIENT_KEYS), ...out };
}

/** platformatic Consumer options. `forever`: retry broker operations without limit (a server). */
export function consumerOptions(
  options: KafkaTransportOptions,
  clientId: string,
  groupId: string,
  forever: boolean,
): Record<string, unknown> {
  const c: KafkaConsumerConfig = options.consumer ?? {};
  const out: Record<string, unknown> = {
    ...rest(c, CONSUMER_KEYS),
    ...baseOptions(options, clientId, forever),
    ...retryOptions(c.retry ?? options.client?.retry, forever),
    groupId,
  };

  if (c.metadataMaxAge !== undefined) out.metadataMaxAge = c.metadataMaxAge;

  out.maxBytes = c.maxBytes ?? KAFKA_DEFAULT_MAX_BYTES;

  if (c.maxWaitTimeInMs !== undefined) out.maxWaitTime = c.maxWaitTimeInMs;

  out.isolationLevel = c.readUncommitted ? 0 : 1;

  if (c.rackId !== undefined) out.clientRack = c.rackId;

  out.autocreateTopics = c.allowAutoTopicCreation ?? true;

  return out;
}

/** platformatic Producer options, with the `send` options (acks, compression, timeout). */
export function producerOptions(
  options: KafkaTransportOptions,
  clientId: string,
  forever: boolean,
): Record<string, unknown> {
  const p: KafkaProducerConfig = options.producer ?? {};
  const out: Record<string, unknown> = {
    ...rest(p, PRODUCER_KEYS),
    ...baseOptions(options, clientId, forever),
    ...retryOptions(p.retry ?? options.client?.retry, forever),
  };

  if (p.metadataMaxAge !== undefined) out.metadataMaxAge = p.metadataMaxAge;

  out.autocreateTopics = p.allowAutoTopicCreation ?? true;

  // Requests and replies are each a send of their own: more of them on their way at once.
  if (p.maxInflights === undefined && options.client?.maxInflights === undefined)
    out.maxInflights = KAFKA_DEFAULT_PRODUCER_INFLIGHTS;

  const send = options.send ?? {};

  if (send.acks !== undefined) out.acks = send.acks;

  if (send.timeout !== undefined) out.timeout = send.timeout;

  if (send.compression !== undefined)
    out.compression =
      typeof send.compression === 'number'
        ? (KAFKA_COMPRESSION[send.compression] ?? 'none')
        : send.compression;

  return out;
}

/** Keys of the options that platformatic can't honour (ignored or dropped), for a warning. */
export function unsupportedOptions(options: KafkaTransportOptions): string[] {
  const out: string[] = [];

  for (const key of DROPPED_CLIENT_KEYS)
    if (options.client?.[key] !== undefined) out.push(`client.${key}`);

  for (const key of DROPPED_KEYS) {
    if (options.consumer?.[key] !== undefined) out.push(`consumer.${key}`);

    if (options.producer?.[key] !== undefined) out.push(`producer.${key}`);
  }

  if (options.consumer?.partitionAssigners) out.push('consumer.partitionAssigners');

  if (options.producer?.createPartitioner) out.push('producer.createPartitioner');

  if (options.producer?.transactionalId) out.push('producer.transactionalId');

  for (const key of ['autoCommitInterval', 'autoCommitThreshold', 'eachBatchAutoResolve'])
    if (options.run?.[key] !== undefined) out.push(`run.${key}`);

  for (const key of ['serializer', 'deserializer'])
    if ((options as Record<string, unknown>)[key] !== undefined) out.push(key);

  return out;
}

/** Logs, once per transport, the options that are ignored. */
export function warnUnsupported(
  options: KafkaTransportOptions,
  warn: (message: string) => void,
): void {
  const unsupported = unsupportedOptions(options);

  if (unsupported.length)
    warn(`KAFKA: ignoring options @platformatic/kafka can't honour: ${unsupported.join(', ')}`);
}
