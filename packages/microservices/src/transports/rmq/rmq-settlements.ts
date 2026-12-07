import type { AmqpChannel, AmqpMessage } from './rmq-package';

/**
 * Which deliveries have been acked, nacked or rejected. Settling a delivery twice makes the
 * broker close the channel (PRECONDITION_FAILED), and the server would stop consuming until
 * it reconnects, so the transport's own nack (`nackOnInternalError`, a message no handler
 * takes) skips one the handler settled already. Each channel's `ack`, `nack` and `reject`
 * are wrapped once to record what they settle, as Nest's ServerRMQ does, so a handler
 * calling them on `getChannelRef()` is seen too.
 */
export class RmqSettlements {
  private readonly settled = new WeakSet<AmqpMessage>();
  private readonly recording = new WeakSet<AmqpChannel>();

  /** Records what `channel` settles from now on. */
  record(channel: AmqpChannel): void {
    if (this.recording.has(channel)) return;
    this.recording.add(channel);
    const settled = this.settled;
    for (const method of ['ack', 'nack', 'reject'] as const) {
      const original = channel[method] as (message: AmqpMessage, ...args: unknown[]) => void;
      (channel as unknown as Record<string, unknown>)[method] = function (
        this: AmqpChannel,
        message: AmqpMessage,
        ...args: unknown[]
      ) {
        const result = original.call(this, message, ...args);
        settled.add(message);
        return result;
      };
    }
  }

  isSettled(message: AmqpMessage): boolean {
    return this.settled.has(message);
  }

  /**
   * Acks (`requeue` undefined) or nacks a delivery on the channel it came on, once. False if
   * it was settled already or its channel has closed (the broker then delivers it again).
   */
  settle(channel: AmqpChannel, message: AmqpMessage, nack?: { requeue: boolean }): boolean {
    if (this.settled.has(message)) return false;
    try {
      if (nack) channel.nack(message, false, nack.requeue);
      else channel.ack(message);
      this.settled.add(message);
      return true;
    } catch {
      // amqplib throws once the channel is closed; the broker requeued the delivery.
      return false;
    }
  }
}
