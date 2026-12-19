import type { RedisClient } from 'bun';
import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';
import type { Redis } from '../redis.constants';
import type { RedisJsonHandler, RedisMessageHandler, RedisUnsubscribe } from '../redis.types';
import { normalize } from '../utils/normalize';
import { ChannelHandlers, type HandlerEntry } from './channel-handlers';
import { ChannelListeners } from './channel-listeners';
import { defaultLogger } from './console-logger';
import { InflightCommands } from './inflight-commands';
import { jsonHandler, notJson } from './json-handler';
import { SubscriberReadiness } from './subscriber-readiness';
import { SubscriberReconnect } from './subscriber-reconnect';
import { followRestore } from './subscriber-restore';

/**
 * Pub/sub for one Redis connection. `publish()` goes through the shared client;
 * subscriptions use a dedicated connection made with Bun's `duplicate()` on the
 * first `subscribe()`, because a client in subscriber mode can't run other
 * commands. That connection is closed on app shutdown.
 *
 * Bun reconnects a dropped connection and subscribes its channels again by
 * itself. If Bun gives up (retries exhausted), the connection is retried at
 * once, then with backoff from `reconnectDelay`; Bun subscribes again on that
 * connect too. Messages published while disconnected are lost: that is Redis
 * pub/sub's at-most-once delivery.
 */
export class RedisPubSub {
  logger: PubSubLogger = defaultLogger();
  /** After Bun gives up on the subscriber: first retry is immediate, then this many ms, doubling to 30s. */
  reconnectDelay = 1000;

  private readonly handlers = new ChannelHandlers(() => this.logger);
  /** Channels SUBSCRIBEd on the subscriber connection. */
  private readonly subscribed = new Set<string>();
  private subscriber: Promise<RedisClient> | undefined;
  private current: RedisClient | undefined;
  private ops: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly inflight = new InflightCommands();
  private readonly listeners = new ChannelListeners(
    (message, channel) => this.handlers.dispatch(message, channel),
    this.inflight,
  );
  private readonly reconnect: SubscriberReconnect;
  private readonly readiness = new SubscriberReadiness(() => this.logger);

  /**
   * @param createSubscriber Returns a new, unconnected client for subscriptions. Default:
   *   `client.duplicate()`. RedisModule passes one without `idleTimeout` when the base
   *   connection sets it, since a quiet channel would otherwise be dropped over and over.
   */
  constructor(
    readonly name: string,
    private readonly client: Redis,
    private readonly createSubscriber?: () => RedisClient,
  ) {
    this.reconnect = new SubscriberReconnect(
      name,
      () => this.logger,
      () => this.reconnectDelay,
      () => this.closed,
    );
  }

  /** Whether the subscriber connection exists and is connected. */
  get connected(): boolean {
    return this.current?.connected ?? false;
  }

  /** Channels with at least one handler. */
  get channels(): string[] {
    return this.handlers.channels();
  }

  /**
   * Resolves once the subscriber connection is up and its subscriptions are in place: at
   * once while connected, else once its first connect ends or, after a reconnect, once Bun's
   * subscribing again is confirmed. Use it before publishing something whose answer
   * arrives on a subscribed channel, so the answer can't come while the subscriber is still
   * away. A channel the server refuses on a reconnect stays silent until the next one (Bun
   * warns). Resolves at once without a subscriber (none was opened, or opening it failed);
   * rejects once closed.
   */
  ready(): Promise<void> {
    return this.readiness.until(
      () => this.current,
      () => this.closed,
    );
  }

  /** Calls `listener` when the subscriber is back after a drop (messages meanwhile are lost). */
  onReconnect(listener: () => void): () => void {
    return this.readiness.onReconnect(listener);
  }

  /** Publish on the shared client. Resolves to the number of subscribers that received it. */
  publish(channel: string, message: string): Promise<number> {
    return this.client.publish(channel, message);
  }

  /** `publish(channel, JSON.stringify(value))`. */
  publishJson(channel: string, value: unknown): Promise<number> {
    const json = JSON.stringify(value);

    return json === undefined ? notJson(channel) : this.publish(channel, json);
  }

  /**
   * Call `handler` for each message on `channel` (or each of several). Resolves
   * once Redis confirms the subscription, to a function that removes it; while the
   * subscriber is disconnected it can resolve before that (Bun subscribes the channel
   * when it reconnects), so await `ready()` before counting on delivery. A handler
   * that throws or rejects is logged; other handlers and the connection are
   * unaffected.
   */
  async subscribe(
    channel: string | readonly string[],
    handler: RedisMessageHandler,
  ): Promise<RedisUnsubscribe> {
    const channels = normalize(channel);

    if (typeof handler !== 'function')
      throw new TypeError('RedisPubSub.subscribe: handler must be a function');

    if (this.closed) throw new Error('RedisPubSub: closed');

    // A fresh entry per call: the same function subscribed twice runs twice and unsubscribes separately.
    const entry: HandlerEntry = { handler };

    this.handlers.add(channels, entry);

    try {
      await this.serial(() => this.sync(channels));

      // close() landed while this was queued.
      if (this.closed) throw new Error('RedisPubSub: closed');
    } catch (error) {
      this.handlers.remove(channels, entry);
      // A multi-channel subscribe can fail part-way (e.g. NOPERM on one channel): undo the
      // channels that did subscribe and now have no handlers.
      this.resync(channels);
      throw this.closed ? new Error('RedisPubSub: closed', { cause: error }) : error;
    }

    let done = false;

    return async () => {
      if (done || this.closed) return;

      done = true;
      this.handlers.remove(channels, entry);

      try {
        await this.serial(() => this.sync(channels));
      } catch (error) {
        // Part-way failure: retry the rest once, in the background.
        this.resync(channels);
        throw error;
      }
    };
  }

  /** Like `subscribe()`, with each message parsed as JSON. Invalid JSON is logged and skipped. */
  subscribeJson<T = unknown>(
    channel: string | readonly string[],
    handler: RedisJsonHandler<T>,
  ): Promise<RedisUnsubscribe> {
    return this.subscribe(
      channel,
      jsonHandler(handler, () => this.logger),
    );
  }

  /** Close the subscriber connection and drop every handler. Later `subscribe()` calls reject. */
  async close(): Promise<void> {
    if (this.closed) return;

    this.closed = true;
    this.reconnect.stop();
    this.inflight.failAll(new Error('RedisPubSub: closed'));
    this.readiness.wake();
    this.handlers.clear();
    this.subscribed.clear();
    const pending = this.subscriber;
    const sub = this.current;

    this.subscriber = undefined;
    this.current = undefined;

    if (sub) {
      // Closed at once, even mid-connect, so shutdown never waits on connectionTimeout.
      sub.onconnect = null;
      sub.onclose = null;
      sub.close();
    }

    // An open() still inside duplicate() sees `closed` when it returns and closes that client;
    // waiting for it here could take connectionTimeout.
    pending?.catch(() => {});
  }

  onApplicationShutdown(): Promise<void> {
    return this.close();
  }

  /** Best-effort, queued sync after a failure; errors are dropped. */
  private resync(channels: string[]): void {
    if (this.closed) return;

    this.serial(() => this.sync(channels)).catch(() => {});
  }

  /** Run subscription changes one at a time, so a fast subscribe/unsubscribe can't reorder. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.ops.then(fn, fn);

    this.ops = run.catch(() => {});

    return run;
  }

  /** Bring Redis in line with `handlers` for these channels. */
  private async sync(channels: string[]): Promise<void> {
    if (this.closed) return;

    const add = channels.filter((c) => this.handlers.has(c) && !this.subscribed.has(c));
    const drop = channels.filter((c) => !this.handlers.has(c) && this.subscribed.has(c));

    if (add.length > 0) {
      const sub = await this.connection();

      await this.listeners.listen(sub, add, (c) => this.subscribed.add(c));
    }

    for (const c of drop) {
      const sub = this.current;

      // While disconnected too, without waiting for the server: Bun would subscribe the
      // channel again when it reconnects, then send this UNSUBSCRIBE after it.
      try {
        if (sub) {
          const unsubscribing = this.inflight.untilClosed(sub.unsubscribe(c));

          if (sub.connected) await unsubscribing;
          else unsubscribing.catch(() => {});

          this.listeners.unsubscribed(c);
        }
      } catch (error) {
        if (sub?.connected) throw error;
      }

      this.subscribed.delete(c);
      this.listeners.forget(c);
    }
  }

  private connection(): Promise<RedisClient> {
    if (!this.subscriber) {
      const opening = this.open();

      this.subscriber = opening;
      this.readiness.opened(opening);
      // A failed open is not cached, so the next subscribe() tries again.
      opening.catch(() => {
        if (this.subscriber === opening) this.subscriber = undefined;
      });
    }

    return this.subscriber;
  }

  private async open(): Promise<RedisClient> {
    const sub = this.createSubscriber ? this.createSubscriber() : await this.client.duplicate();

    if (this.closed) {
      sub.close();
      throw new Error('RedisPubSub: closed');
    }

    // Kept before connecting, so close() can abort a connect that hangs.
    this.current = sub;

    // A client that isn't connected (a new one, or duplicate() of a client that isn't
    // connected) is connected now, so onconnect means "reconnected".
    if (!sub.connected) {
      try {
        await sub.connect();
      } catch (error) {
        if (this.current === sub) this.current = undefined;

        sub.close();
        throw this.closed ? new Error('RedisPubSub: closed') : error;
      }
    }

    if (this.closed) {
      sub.close();
      throw new Error('RedisPubSub: closed');
    }

    // Bun subscribes the channels again itself: subscribing from here would add a listener.
    sub.onconnect = () => this.reconnected(sub);

    sub.onclose = (error) => {
      this.inflight.failAll(error ?? new Error('Connection closed'));
      this.reconnect.lost(sub, error);
    };

    return sub;
  }

  /** The subscriber is back: follow Bun's restore of its channels (see followRestore()). */
  private reconnected(sub: RedisClient): void {
    this.reconnect.reset();

    if (this.closed) return;

    const restored = this.readiness.restore();

    void followRestore(sub, {
      subscribed: this.subscribed,
      listeners: this.listeners,
      inflight: this.inflight,
      logger: () => this.logger,
      closed: () => this.closed,
      serial: (fn) => this.serial(fn),
    }).finally(restored);
    // After the restore is tracked: a listener that throws can't keep ready() from waiting.
    this.readiness.reconnected();
  }
}
