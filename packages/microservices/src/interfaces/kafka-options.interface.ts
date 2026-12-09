/**
 * The Kafka transport's options, mapped onto `@platformatic/kafka`. The keys typed here are
 * the ones the transport reads. Any other key of `client`, `consumer` or `producer` is passed
 * to platformatic's client options as it is, unchecked (platformatic validates them when the
 * client is created). See the README's Kafka section for what is honoured, what is mapped and
 * what is unsupported.
 */
export interface KafkaTransportOptions {
  /** Appended to `client.clientId` and `consumer.groupId`. Default `-server` / `-client`. */
  postfixId?: string;
  client?: KafkaClientConfig;
  consumer?: KafkaConsumerConfig;
  producer?: KafkaProducerConfig;
  /** How records are processed. */
  run?: KafkaRunConfig;
  /** Where a group with no committed offset starts reading. */
  subscribe?: { fromBeginning?: boolean };
  /**
   * Native wire: the topic clients send credit and cancels of streamed replies to, keyed by
   * server (every server reads it from the end, keeping its own). Servers create it if they
   * may. `false`: streams aren't paced or cancelled. Default `'bunavel.control'`.
   */
  controlTopic?: string | false;
  /** Options for every record sent. */
  send?: KafkaSendConfig;
  /** How received records are decoded. */
  parser?: KafkaParserConfig;
  /** Client: no consumer, so no replies: `emit()` only. Default false. */
  producerOnlyMode?: boolean;
  /**
   * Client: the patterns it will `send()` to, whose reply topics (`<pattern>.reply`) it
   * subscribes to when it connects (or call `subscribeToResponseOf()` on the transport).
   * A pattern not listed is subscribed to on its first `send()`, which then waits for
   * the consumer group to rebalance.
   */
  subscribeToResponseOf?: Array<string | Record<string, unknown>>;
  /**
   * Server: records held in memory (queued plus in flight) beyond which fetching pauses
   * until handlers catch up. Default 1024. Memory also holds one fetch's worth on top
   * (`consumer.maxBytes`, 4 MiB by default).
   */
  maxBufferedMessages?: number;
  /**
   * Server: ms `listen()` waits for a broker before it rejects. Default: no limit (it keeps
   * trying, with a warning per failed attempt; `close()` stops it).
   */
  startupTimeout?: number;
}

export interface KafkaSasl {
  mechanism: 'plain' | 'scram-sha-256' | 'scram-sha-512' | 'oauthbearer' | (string & {});
  username?: string;
  password?: string;
  [key: string]: unknown;
}

export interface KafkaRetryConfig {
  /** Attempts after the first. A server retries forever unless set. */
  retries?: number;
  /** ms before the first retry. Default 300. */
  initialRetryTime?: number;
  /** Longest ms between retries. Default 30_000. */
  maxRetryTime?: number;
  /** Growth of the wait between retries. Default 2. */
  multiplier?: number;
}

export interface KafkaClientConfig {
  /** `host:port` of the bootstrap brokers. Default: KAFKA_BROKERS (comma-separated), else `localhost:9092`. */
  brokers?: string[] | string;
  /** Default `bunavel-consumer`, plus `postfixId`. */
  clientId?: string;
  /** TLS: `true`, or `tls.connect()` options. */
  ssl?: boolean | Record<string, unknown>;
  sasl?: KafkaSasl;
  /** ms to open a connection. */
  connectionTimeout?: number;
  /** ms a request waits for its response. */
  requestTimeout?: number;
  retry?: KafkaRetryConfig;
  [option: string]: unknown;
}

export interface KafkaConsumerConfig {
  /** Default `bunavel-group`, plus `postfixId`. */
  groupId?: string;
  sessionTimeout?: number;
  rebalanceTimeout?: number;
  heartbeatInterval?: number;
  metadataMaxAge?: number;
  /** Create the topics it subscribes to when they don't exist. Default true. */
  allowAutoTopicCreation?: boolean;
  /** Bytes one fetch may return for one partition. */
  maxBytesPerPartition?: number;
  minBytes?: number;
  /** Bytes one fetch may return. Default 4 MiB. */
  maxBytes?: number;
  maxWaitTimeInMs?: number;
  /** Read records of transactions not yet committed. Default false. */
  readUncommitted?: boolean;
  rackId?: string;
  retry?: KafkaRetryConfig;
  /** Not supported: ignored (a warning is logged). */
  partitionAssigners?: unknown[];
  [option: string]: unknown;
}

export interface KafkaProducerConfig {
  idempotent?: boolean;
  metadataMaxAge?: number;
  allowAutoTopicCreation?: boolean;
  retry?: KafkaRetryConfig;
  [option: string]: unknown;
}

export interface KafkaRunConfig {
  /**
   * Commit each record's offset once its handler (and its replies) are done. Default true.
   * With false nothing is committed for you: call `KafkaContext.commit()`.
   */
  autoCommit?: boolean;
  /** Partitions whose records are handled at once (each in order). Default: every assigned one. */
  partitionsConsumedConcurrently?: number;
  /**
   * Replies of one partition on their way to the broker at once. Default 64: a request's
   * reply is published and the partition's next record runs without waiting for it to land;
   * a reply that fails is published again after a backoff (its handler doesn't run again),
   * and no record after it is committed until it lands. 1: each record waits for its reply,
   * and one whose reply fails runs again (the throughput of a partition is then one broker
   * round trip per request).
   */
  repliesInFlight?: number;
  /**
   * Retries of a failed record before the server gives up on it. Default: no limit (a
   * record retries until it succeeds, and its partition waits behind it). A guard or schema
   * refusal fails the same way every time, so under the default it retries forever.
   * Given up, an event goes to `deadLetterTopic` if set (else it is logged and skipped), and
   * a request held back by a KafkaRetriableException gets that error as its reply. Either way
   * the record is committed.
   */
  maxRetries?: number;
  /**
   * Topic an event goes to once `maxRetries` is exhausted: the original key, value and
   * headers, plus `kafka_dlt-original-topic`, `-original-partition`, `-original-offset`,
   * `kafka_dlt-error` and `kafka_dlt-attempts`.
   */
  deadLetterTopic?: string;
  [option: string]: unknown;
}

export interface KafkaSendConfig {
  /** -1 (all in-sync replicas, the default), 0 or 1. */
  acks?: number;
  /** A codec number (0 none, 1 gzip, 2 snappy, 3 lz4, 4 zstd), or a name. */
  compression?: number | 'none' | 'gzip' | 'snappy' | 'lz4' | 'zstd';
  /** ms the broker waits for the acks. */
  timeout?: number;
}

export interface KafkaParserConfig {
  /** Keep values as Buffers instead of decoding them. Default false. */
  keepBinary?: boolean;
  /** Largest record (key, value and headers), in bytes. Default 16 MiB; a larger one is skipped. */
  maxMessageSize?: number;
}
