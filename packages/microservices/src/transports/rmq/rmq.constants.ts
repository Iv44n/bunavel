/** Defaults and texts for the RMQ transport. */
export const RMQ_DEFAULT_URL = 'amqp://localhost';
export const RMQ_DEFAULT_QUEUE = '';
export const RMQ_DEFAULT_PREFETCH_COUNT = 0;
export const RMQ_DEFAULT_NOACK = true;
export const RMQ_DEFAULT_PERSISTENT = false;
export const RMQ_DEFAULT_MAX_MESSAGE_SIZE = 16 * 1024 * 1024;
/** RabbitMQ's direct reply-to pseudo-queue. */
export const RMQ_REPLY_QUEUE = 'amq.rabbitmq.reply-to';
/** AMQP short strings (routing keys, replyTo, correlationId, header names) hold 255 bytes. */
export const RMQ_MAX_SHORT_STRING_LENGTH = 255;
export const RMQ_SEPARATOR = '.';
export const RMQ_WILDCARD_SINGLE = '*';
export const RMQ_WILDCARD_ALL = '#';

// Word for word as @nestjs/microservices logs them.
export const rmqNoEventHandler = (pattern: string): string =>
  `An unsupported event was received. It has been negative acknowledged, so it will not be re-delivered. Pattern: ${pattern}`;
export const rmqNoMessageHandler = (pattern: string): string =>
  `An unsupported message was received. It has been negative acknowledged, so it will not be re-delivered. Pattern: ${pattern}`;
