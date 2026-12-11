import type { KafkaMessage, RawHeaderValue } from '../transports/kafka/kafka-parser';
import type { PlatformaticConsumer, PlatformaticProducer } from '../transports/kafka/kafka-package';

/**
 * The Kafka transport's context: the record, its partition and topic,
 * and the consumer and producer it came through (`@platformatic/kafka`'s).
 *
 *   @EventPattern('orders.created')
 *   created(order: Order, ctx: KafkaContext) {
 *     const { offset, headers } = ctx.getMessage();
 *     ...
 *   }
 */
export class KafkaContext {
  constructor(
    private readonly args: [
      message: KafkaMessage,
      partition: number,
      topic: string,
      consumer: PlatformaticConsumer,
      heartbeat: () => Promise<void>,
      producer: PlatformaticProducer,
    ],
    private readonly rawHeaders: Record<string, RawHeaderValue> = {},
    private readonly commitFn: () => Promise<void> = async () => {},
  ) {}

  /** The record, decoded: `key`, `value`, `headers`, `offset` and `timestamp` (strings). */
  getMessage(): KafkaMessage {
    return this.args[0];
  }

  getPartition(): number {
    return this.args[1];
  }

  getTopic(): string {
    return this.args[2];
  }

  /** platformatic's Consumer. */
  getConsumer(): PlatformaticConsumer {
    return this.args[3];
  }

  /** platformatic heartbeats on its own, so this resolves at once. */
  getHeartbeat(): () => Promise<void> {
    return this.args[4];
  }

  /** platformatic's Producer. */
  getProducer(): PlatformaticProducer {
    return this.args[5];
  }

  /** The headers with one UTF-8 text value each, as they arrived. */
  getMetadata(): Record<string, string> {
    const out: Record<string, string> = {};

    for (const [key, value] of Object.entries(this.rawHeaders)) {
      if (!Buffer.isBuffer(value)) continue;

      const text = value.toString();

      if (Buffer.from(text).equals(value)) out[key] = text;
    }

    return out;
  }

  /**
   * Commit this record's offset (the next one to read is the one after it). With
   * `run.autoCommit: false` nothing is committed for you; otherwise it is committed once the
   * handler is done anyway. Offsets only move forward: committing an earlier record does
   * nothing once a later one is.
   */
  commit(): Promise<void> {
    return this.commitFn();
  }
}
