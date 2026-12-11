import { KafkaContext } from '../../context/kafka.context';
import { isRetriableError } from '../../exceptions/kafka-retriable.exception';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { DispatchResult, MessageDispatcher } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import { ReplyClosedError, ReplySerializationError } from '../../server/reply-errors';
import { KAFKA_TOPIC_NAME, KafkaHeaders } from './kafka.constants';
import { deadLetterRecord, describeError } from './kafka-dead-letter';
import type { Codec } from '../../interfaces/codec.interface';
import type { StreamPeer } from '../../interfaces/transport.interface';
import { CREDIT_HEADER } from './kafka-marker';
import { KafkaMessageTooLargeError, rawHeaders, type KafkaParser } from './kafka-parser';
import type { PlatformaticConsumer, PlatformaticProducer } from './kafka-package';
import { retryDelay, type Delivery, type RecordOutcome } from './kafka-partitions';
import type { ReplyWindow } from './kafka-reply-window';
import { replyRecord, toProduced } from './kafka-serializer';

type ProducedMessage = ReturnType<typeof toProduced>;

export interface RecordHandlerDeps {
  dispatcher: MessageDispatcher;
  parser: KafkaParser;
  logger: ServerLogger;
  /** The topics this server handles: it never replies on one of them. */
  routes: ReadonlySet<string>;
  autoCommit: boolean;
  retryInitial: number;
  retryMax: number;
  /** Retries before giving up on a record; undefined: no limit. */
  maxRetries: number | undefined;
  deadLetterTopic: string | undefined;
  consumer: () => PlatformaticConsumer;
  producer: () => PlatformaticProducer | undefined;
  /** Who native clients' requests come from (the control topic's reader), if anyone. */
  controlPeer?: () => StreamPeer | undefined;
  /** Commits a record, tracked so close() waits for it. */
  commit(delivery: Delivery): Promise<void>;
  /** Replies on their way and commits in offset order (see ReplyWindow). */
  window: ReplyWindow;
  /** `run.repliesInFlight`: 1, each record waits for its reply to land. */
  repliesInFlight: number;
}

const heartbeat = async () => {};

/**
 * Turns one record into a dispatch, and decides what becomes of it once its handlers are
 * done:
 * - a record with `kafka_correlationId` and `kafka_replyTopic`, on a topic with a
 *   @MessagePattern handler, is a request: what the handler returns (an error included) is
 *   published to the reply topic, and the record is committed. With `run.repliesInFlight`
 *   above 1 (the default), the partition's next record doesn't wait for the reply to land,
 *   and a reply that fails is published again (see ReplyWindow); with 1, it waits, and a
 *   record whose reply fails isn't committed and runs again;
 * - anything else is an event: committed once its handlers succeed; one that fails (or is
 *   refused by a guard or a schema) runs again after a backoff;
 * - a request whose handler throws a KafkaRetriableException before its first reply value
 *   gets no reply and runs again;
 * - after `run.maxRetries` retries an event goes to `run.deadLetterTopic` (or is logged and
 *   skipped) and a held-back request gets its error as the reply, and both are committed;
 * - a record too large to parse, or a request that can't be answered (an invalid
 *   correlation id or reply topic), is logged and committed; so is one of another codec or
 *   wire version, a request among them first answered with the reason.
 */
export class KafkaRecordHandler {
  constructor(private readonly deps: RecordHandlerDeps) {}

  handle(delivery: Delivery): Promise<RecordOutcome> {
    const { message } = delivery;
    const { logger, parser, dispatcher } = this.deps;
    let parsed: ReturnType<KafkaParser['parse']>;

    try {
      parsed = parser.parse(message);
    } catch (error) {
      logger.error(`KAFKA: record skipped (${where(delivery)}): ${(error as Error).message}`);

      if (error instanceof KafkaMessageTooLargeError) return this.done(delivery, true);

      return this.refuse(delivery, (error as Error).message).then(() => this.done(delivery, true));
    }

    const { message: record, raw, reading } = parsed;
    const topic = message.topic;
    const correlationId = record.headers[KafkaHeaders.CORRELATION_ID] as string | null | undefined;
    const replyTopic = record.headers[KafkaHeaders.REPLY_TOPIC] as string | null | undefined;
    const replyPartition =
      (record.headers[KafkaHeaders.REPLY_PARTITION] as string | null | undefined) ?? null;
    const isRequest =
      !!correlationId && !!replyTopic && (dispatcher.hasMessageHandler?.(topic) ?? true);

    if (isRequest && !this.canReply(topic, correlationId, replyTopic))
      return this.done(delivery, true);

    const context = () =>
      new KafkaContext(
        [record, message.partition, topic, this.deps.consumer(), heartbeat, this.deps.producer()!],
        raw,
        () => this.deps.commit(delivery),
      );
    // Answered as it was read: a request of the 'nest' wire in its format.
    const codec = reading.kind === 'native' ? reading.codec : undefined;
    const send = (packet: WritePacket) =>
      this.publish(packet, replyTopic!, correlationId!, replyPartition, codec);
    let replied = false;
    let heldBack: WritePacket | undefined;
    let replyFailed = false;
    let landing: (() => Promise<unknown>) | undefined;

    const reply = (packet: WritePacket): Promise<unknown> | void => {
      // Retriable before any value: no reply; the next run answers.
      if (!replied && packet.err && isRetriableError(packet.err)) {
        heldBack = packet;

        return;
      }

      const first = !replied;

      replied = true;

      if (first && packet.isDisposed && this.deps.repliesInFlight > 1) {
        // The whole reply: published without the partition waiting for it (see ReplyWindow).
        let produced: ProducedMessage;

        try {
          produced = this.encode(packet, replyTopic!, correlationId!, replyPartition, codec);
        } catch (error) {
          return Promise.reject(error);
        }

        landing = () => this.produce(produced);

        return;
      }

      const sent = send(packet);

      // An unserializable reply is answered with an internal error instead: not a failure here.
      sent.catch((e: unknown) => {
        if (!(e instanceof ReplySerializationError)) replyFailed = true;
      });

      return sent;
    };

    return new Promise<RecordOutcome>((resolve) => {
      const settle = (result: DispatchResult) => {
        if (replyFailed) {
          logger.warn(
            `KAFKA: a reply could not be published (${where(delivery)}); running the request again`,
          );

          return resolve('retry');
        }

        const failed = heldBack !== undefined || (!isRequest && result.failed);

        if (!failed) return void this.done(delivery, false, landing).then(resolve);

        const error = heldBack?.err ?? result.error;

        if (!this.exhausted(delivery)) {
          const wait = retryDelay(delivery.attempt, this.deps.retryInitial, this.deps.retryMax);

          logger.warn(
            `KAFKA: ${isRequest ? 'request' : 'event'} failed (${where(delivery)}, attempt ${delivery.attempt}), running it again in ${wait}ms: ${describeError(error)}`,
          );

          return resolve('retry');
        }

        void this.giveUp(delivery, error, heldBack && send(heldBack)).then(resolve);
      };

      const native = reading.kind === 'native';
      const credit = Number(native ? record.headers[CREDIT_HEADER] : undefined);

      dispatcher.dispatch(
        isRequest
          ? credit > 0
            ? { pattern: topic, data: record.value, id: correlationId, credit }
            : { pattern: topic, data: record.value, id: correlationId }
          : { pattern: topic, data: record.value },
        context,
        reply,
        settle,
        undefined,
        native ? this.deps.controlPeer?.() : undefined,
      );
    });
  }

  /**
   * A request this side can't read (another codec or wire version): its requester, named by
   * the raw headers, is told why in the 'nest' format (JSON), which every client reads.
   */
  private async refuse(delivery: Delivery, reason: string): Promise<void> {
    const { message } = delivery;
    const raw = rawHeaders(message);

    const text = (name: string) => {
      const value = raw[name];
      const first = Array.isArray(value) ? value[0] : value;

      return first ? first.toString() : undefined;
    };

    const correlationId = text(KafkaHeaders.CORRELATION_ID);
    const replyTopic = text(KafkaHeaders.REPLY_TOPIC);

    if (!correlationId || !replyTopic) return;

    if (!(this.deps.dispatcher.hasMessageHandler?.(message.topic) ?? true)) return;

    if (!this.canReply(message.topic, correlationId, replyTopic)) return;

    const out = { err: reason, status: 'error', isDisposed: true } as WritePacket;
    const partition = text(KafkaHeaders.REPLY_PARTITION) ?? null;

    await this.publish(out, replyTopic, correlationId, partition, undefined).catch((e: unknown) =>
      this.deps.logger.warn(
        `KAFKA: could not tell a refused request's client why (${where(delivery)}): ${describeError(e)}`,
      ),
    );
  }

  private exhausted(delivery: Delivery): boolean {
    const max = this.deps.maxRetries;

    return max !== undefined && delivery.attempt > max;
  }

  /** Retries exhausted: dead-letter (an event) or reply the held-back error (a request), commit. */
  private async giveUp(
    delivery: Delivery,
    error: unknown,
    replying: Promise<unknown> | undefined,
  ): Promise<RecordOutcome> {
    const { logger, deadLetterTopic } = this.deps;
    const attempts = delivery.attempt;

    try {
      if (replying) await replying;
      else if (deadLetterTopic) {
        const producer = this.deps.producer();

        if (!producer) throw new ReplyClosedError();

        await producer.send({
          messages: [deadLetterRecord(deadLetterTopic, delivery.message, error, attempts)],
        });
      }
    } catch (publishError) {
      logger.warn(
        `KAFKA: could not publish a given-up record (${where(delivery)}): ${describeError(publishError)}; running it again`,
      );

      return 'retry';
    }

    logger.error(
      `KAFKA: gave up after ${attempts} attempts (${where(delivery)})${replying ? ', replied with its error' : deadLetterTopic ? `, sent to ${deadLetterTopic}` : ', skipped'}: ${describeError(error)}`,
    );

    return this.done(delivery, true);
  }

  /**
   * Commits (unless `run.autoCommit` is false, or `always` overrides it for a skipped record),
   * once `landing` (its reply, if published without waiting) has. The partition's next record
   * doesn't wait for the commit: commits go in offset order (see ReplyWindow).
   */
  private async done(
    delivery: Delivery,
    always = false,
    landing?: () => Promise<unknown>,
  ): Promise<RecordOutcome> {
    const commit = this.deps.autoCommit || always ? () => this.deps.commit(delivery) : undefined;

    await this.deps.window.take(delivery, landing, commit);

    return 'done';
  }

  /** Checks on the reply topic: a valid name, and not one this server handles. */
  private canReply(topic: string, correlationId: string, replyTopic: string): boolean {
    const { logger, routes } = this.deps;

    const drop = (why: string) => {
      logger.error(
        `KAFKA: ${why}, so it cannot be answered and has been dropped. Message pattern: ${topic}`,
      );

      return false;
    };

    if (correlationId.length > 256) return drop('the correlation id of the message is not valid');

    if (!KAFKA_TOPIC_NAME.test(replyTopic))
      return drop('the reply topic of the message is not a valid topic name');

    if (routes.has(replyTopic))
      return drop('the reply topic of the message is one this server does not reply on');

    return true;
  }

  private publish(
    packet: WritePacket,
    replyTopic: string,
    correlationId: string,
    replyPartition: string | null,
    codec: Codec | undefined,
  ): Promise<unknown> {
    let message: ProducedMessage;

    try {
      message = this.encode(packet, replyTopic, correlationId, replyPartition, codec);
    } catch (error) {
      return Promise.reject(error);
    }

    return this.produce(message);
  }

  /** The reply as produced; throws ReplySerializationError. */
  private encode(
    packet: WritePacket,
    replyTopic: string,
    correlationId: string,
    replyPartition: string | null,
    codec: Codec | undefined,
  ): ProducedMessage {
    try {
      return toProduced(replyTopic, replyRecord(packet, correlationId, replyPartition, codec));
    } catch (error) {
      throw new ReplySerializationError(error);
    }
  }

  private produce(message: ProducedMessage): Promise<unknown> {
    const producer = this.deps.producer();

    if (!producer) return Promise.reject(new ReplyClosedError());

    return producer.send({ messages: [message] });
  }
}

const where = ({ message }: Delivery) =>
  `topic "${message.topic}", partition ${message.partition}, offset ${message.offset}`;
