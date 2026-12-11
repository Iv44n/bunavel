import type { RedisClient } from 'bun';
import type { Listener } from '../redis.types';
import type { InflightCommands } from './inflight-commands';

/**
 * The listeners registered with Bun per channel. Bun keeps listeners across reconnects and
 * can keep one from a subscribe() that failed; only the current one per channel delivers,
 * so nothing is delivered twice, and stale ones are pruned.
 */
export class ChannelListeners {
  private readonly current = new Map<string, Listener>();
  /** Every listener Bun may hold per channel (current or stale). */
  private readonly registered = new Map<string, Set<Listener>>();

  constructor(
    private readonly deliver: (message: string, channel: string) => void,
    private readonly inflight: InflightCommands,
  ) {}

  /**
   * Subscribe on Bun with a fresh listener that becomes the current one for `channels`,
   * calling `subscribed` for each once it is. One channel per command: in Bun 1.4.5 a
   * multi-channel UNSUBSCRIBE resolves on its first reply and the rest resolve later
   * commands, and a multi-channel SUBSCRIBE after leaving subscriber mode can register
   * nothing. Single-channel commands behave.
   */
  async listen(
    sub: RedisClient,
    channels: string[],
    subscribed: (channel: string) => void,
  ): Promise<void> {
    const listener: Listener = (message, channel) => {
      if (this.current.get(channel) === listener) this.deliver(message, channel);
    };

    for (const c of channels) {
      let set = this.registered.get(c);

      if (!set) this.registered.set(c, (set = new Set()));

      set.add(listener);
      await this.inflight.untilClosed(sub.subscribe(c, listener));
      // Switch only once it is registered: until then the previous listener keeps delivering.
      this.current.set(c, listener);
      subscribed(c);
    }

    await this.prune(sub, channels);
  }

  /**
   * Best effort: remove listeners Bun holds for `channels` that are no longer current.
   * Removing one that isn't the channel's last is local; removing the last also unsubscribes
   * the channel, which only happens for channels without handlers. Stops at the first error
   * (e.g. ERR_REDIS_INVALID_STATE once the client has left subscriber mode).
   */
  async prune(sub: RedisClient, channels: Iterable<string>): Promise<void> {
    for (const c of channels) {
      const set = this.registered.get(c);

      if (!set) continue;

      const current = this.current.get(c);

      for (const l of set) {
        if (l === current) continue;

        try {
          await this.inflight.untilClosed(sub.unsubscribe(c, l));
        } catch {
          return;
        }

        set.delete(l);
      }

      if (set.size === 0) this.registered.delete(c);
    }
  }

  /** Channels Bun may still hold a listener for, other than those `keep` accepts. */
  held(keep: (channel: string) => boolean): string[] {
    return [...this.registered.keys()].filter((c) => !keep(c));
  }

  /** The channel was unsubscribed on Bun: no listener of it remains. */
  unsubscribed(channel: string): void {
    this.registered.delete(channel);
  }

  /** Stop delivering the channel (it has no handlers left). */
  forget(channel: string): void {
    this.current.delete(channel);
  }
}
