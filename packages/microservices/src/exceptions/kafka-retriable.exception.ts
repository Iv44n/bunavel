import { RpcException } from './rpc.exception';

/** Marks the error a KafkaRetriableException is replied with, so the transport can hold it back. */
export const KAFKA_RETRIABLE = Symbol.for('bunavel:microservices:kafka-retriable');

/**
 * A transient failure: on Kafka the record isn't
 * committed and is delivered again, after a backoff, instead of the error being replied.
 * Thrown by a request handler before its first reply value, the request gets no error reply
 * (the redelivery is answered); thrown later in a streamed reply, it is replied as an error.
 * On other transports it is an RpcException like any other.
 */
export class KafkaRetriableException extends RpcException {
  override getError(): string | object {
    const error = super.getError();
    const body = typeof error === 'object' ? { ...error } : { status: 'error', message: error };

    // Not enumerable: invisible to JSON, and so to the wire.
    Object.defineProperty(body, KAFKA_RETRIABLE, { value: true });

    return body;
  }
}

export const isRetriableError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as Record<symbol, unknown>)[KAFKA_RETRIABLE] === true;
