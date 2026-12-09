/** Defaults, headers and texts of the Kafka transport. */
export const KAFKA_DEFAULT_BROKER = 'localhost:9092';
export const KAFKA_DEFAULT_CLIENT = 'bunavel-consumer';
export const KAFKA_DEFAULT_GROUP = 'bunavel-group';
export const KAFKA_SERVER_POSTFIX = '-server';
export const KAFKA_CLIENT_POSTFIX = '-client';
export const KAFKA_REPLY_SUFFIX = '.reply';
/** Largest record the parser decodes by default. */
export const KAFKA_DEFAULT_MAX_MESSAGE_SIZE = 16 * 1024 * 1024;
/** Records a server holds (queued and in flight) before it stops fetching. */
export const KAFKA_DEFAULT_MAX_BUFFERED = 1024;
/** Replies of one partition published at once without the next record waiting for them. */
export const KAFKA_DEFAULT_REPLIES_IN_FLIGHT = 64;
/** Requests a producer has on one broker connection at once (platformatic's default is 5). */
export const KAFKA_DEFAULT_PRODUCER_INFLIGHTS = 16;
/** Bytes a fetch may return (platformatic's own default is 50 MB), unless `consumer.maxBytes` is set. */
export const KAFKA_DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
/** Topic names the broker accepts (a reply topic is checked against it). */
export const KAFKA_TOPIC_NAME = /^[a-zA-Z0-9._-]{1,249}$/;

/** The headers the transport puts on records. */
export const KafkaHeaders = {
  CORRELATION_ID: 'kafka_correlationId',
  REPLY_TOPIC: 'kafka_replyTopic',
  REPLY_PARTITION: 'kafka_replyPartition',
  NEST_ERR: 'kafka_nest-err',
  NEST_IS_DISPOSED: 'kafka_nest-is-disposed',
  NEST_NO_RESPONSE: 'kafka_nest-no-response',
} as const;

/** Headers added to a record published to the dead-letter topic. */
export const KafkaDeadLetterHeaders = {
  TOPIC: 'kafka_dlt-original-topic',
  PARTITION: 'kafka_dlt-original-partition',
  OFFSET: 'kafka_dlt-original-offset',
  ERROR: 'kafka_dlt-error',
  ATTEMPTS: 'kafka_dlt-attempts',
} as const;

/** Compression codecs, by number (0 none ... 4 zstd). */
export const KAFKA_COMPRESSION = ['none', 'gzip', 'snappy', 'lz4', 'zstd'] as const;

/** Redelivery of a failed record: first wait, longest wait. */
export const KAFKA_RETRY_INITIAL = 300;
export const KAFKA_RETRY_MAX = 30_000;

export const invalidKafkaClientTopic = (topic: string): string =>
  `The client consumer did not subscribe to the corresponding reply topic (${topic}).`;
