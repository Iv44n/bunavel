import type { AmqpChannel, AmqpMessage } from '../transports/rmq/rmq-package';
import type { RmqSettlements } from '../transports/rmq/rmq-settlements';

/**
 * The RMQ transport's context (Nest's `RmqContext`): the delivery, the amqplib channel it
 * came on and its pattern. With `noAck: false`, acknowledge the message yourself, as in Nest:
 *
 *   @MessagePattern('order.create')
 *   create(order: Order, ctx: RmqContext) {
 *     const saved = this.orders.save(order);
 *     ctx.ack(); // or ctx.getChannelRef().ack(ctx.getMessage())
 *     return saved;
 *   }
 */
export class RmqContext {
  constructor(
    private readonly args: [message: AmqpMessage, channel: AmqpChannel, pattern: string],
    private readonly settlements?: RmqSettlements,
    /** Consumed with `noAck: true`: the broker settled it, and ack() / nack() do nothing. */
    private readonly autoAcked = false,
  ) {}

  /** The delivery: `content`, `fields` (deliveryTag, redelivered...) and `properties`. */
  getMessage(): AmqpMessage {
    return this.args[0];
  }

  /** The amqplib channel the message came on: ack and nack on this one. */
  getChannelRef(): AmqpChannel {
    return this.args[1];
  }

  getPattern(): string {
    return this.args[2];
  }

  /** The message's string headers (Nest's `getMetadata()`); others are on `getMessage()`. */
  getMetadata(): Record<string, string> | undefined {
    const headers = this.args[0].properties.headers;
    if (typeof headers !== 'object' || headers === null) return undefined;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers))
      if (typeof value === 'string') out[key] = value;
    return out;
  }

  /**
   * Acknowledge the message (with `noAck: false`). Once only: false if it was settled
   * already, its channel has closed (the broker then delivers it again), or the server
   * consumes with `noAck: true`.
   */
  ack(): boolean {
    return this.settle();
  }

  /**
   * Negatively acknowledge it: dead-lettered (or dropped, without a dead-letter exchange) by
   * default. `requeue: true` puts it back at the head of the queue, where it is delivered
   * again at once: check `getMessage().fields.redelivered` so a message that always fails
   * doesn't loop.
   */
  nack(options: { requeue?: boolean } = {}): boolean {
    return this.settle({ requeue: options.requeue ?? false });
  }

  private settle(nack?: { requeue: boolean }): boolean {
    // Acking a delivery the broker didn't expect an ack for closes the channel.
    if (this.autoAcked) return false;
    const [message, channel] = this.args;
    if (this.settlements) return this.settlements.settle(channel, message, nack);
    try {
      if (nack) channel.nack(message, false, nack.requeue);
      else channel.ack(message);
      return true;
    } catch {
      return false;
    }
  }
}
