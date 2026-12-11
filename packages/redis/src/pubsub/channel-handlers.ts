import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';
import type { RedisMessageHandler } from '../redis.types';
import { isThenable } from '../utils/is-thenable';

/** One subscribe() call's handler: a fresh entry each time, so the same function can run twice. */
export interface HandlerEntry {
  readonly handler: RedisMessageHandler;
}

/** The handlers subscribed per channel, and the fan-out of a message to them. */
export class ChannelHandlers {
  private readonly byChannel = new Map<string, Set<HandlerEntry>>();

  constructor(private readonly logger: () => PubSubLogger) {}

  has(channel: string): boolean {
    return this.byChannel.has(channel);
  }

  /** Channels with at least one handler. */
  channels(): string[] {
    return [...this.byChannel.keys()];
  }

  add(channels: string[], entry: HandlerEntry): void {
    for (const c of channels) {
      let set = this.byChannel.get(c);

      if (!set) this.byChannel.set(c, (set = new Set()));

      set.add(entry);
    }
  }

  remove(channels: string[], entry: HandlerEntry): void {
    for (const c of channels) {
      const set = this.byChannel.get(c);

      if (set?.delete(entry) && set.size === 0) this.byChannel.delete(c);
    }
  }

  clear(): void {
    this.byChannel.clear();
  }

  /** Fans a message out to the channel's handlers; one that throws or rejects is logged. */
  dispatch(message: string, channel: string): void {
    const set = this.byChannel.get(channel);

    if (!set) return;

    // Snapshot: a handler subscribed while this message is dispatched starts with the next one.
    for (const { handler } of Array.from(set)) {
      try {
        const result = handler(message, channel);

        if (isThenable(result))
          Promise.resolve(result).catch((error: unknown) => this.failed(channel, error));
      } catch (error) {
        this.failed(channel, error);
      }
    }
  }

  private failed(channel: string, error: unknown): void {
    this.logger().error(`handler for "${channel}" failed`, error);
  }
}
