import type { WsAdapter } from '@bunavel/http/ws';
import type { RedisClient } from 'bun';
import type { PubSubLogger } from '../interfaces/pubsub-logger.interface';
import { consoleLogger } from '../pubsub/console-logger';
import { RedisPubSub } from '../pubsub/redis-pubsub';
import type { Redis } from '../redis.constants';
import { subscriberFactories } from '../redis.providers';

/** How long close() waits for publishes still in flight (a Redis that stopped answering). */
const FLUSH_MS = 2_000;

export interface RedisWsAdapterOptions {
  /** The Redis channel the instances share. Default `'bunavel:ws'`; apps sharing a Redis need their own. */
  channel?: string;
  /** Where failed publishes and bad messages are logged. Default: the console. */
  logger?: PubSubLogger;
}

/**
 * Carries WebSocket broadcasts between app instances over Redis pub/sub (Bun's RedisClient),
 * so `WsServer.to(room).emit()`, `client.broadcast()` and namespace emits reach clients
 * connected to any instance:
 *
 *   const app = await Bunavel.create(AppModule);
 *   app.useWebSocketAdapter(new RedisWsAdapter(app.get(Redis)));
 *
 * Publishes go through `client`; subscriptions use a duplicate connection, re-subscribed
 * after a reconnect. Redis pub/sub is at-most-once: broadcasts sent while an instance is
 * disconnected from Redis don't reach its clients. The client is the app's: closing the
 * adapter closes only its own subscriber connection.
 */
export class RedisWsAdapter implements WsAdapter {
  /** Tells this instance's messages apart, so it never delivers its own broadcasts twice. */
  readonly instanceId = crypto.randomUUID();
  readonly channel: string;
  /** Built by each open(): a closed RedisPubSub can't subscribe again (listen() retried). */
  private pubsub: RedisPubSub | undefined;
  private readonly logger: PubSubLogger;
  private readonly client: Redis;
  /**
   * The latest publish: replies on one connection come in order, so once it settles every
   * earlier one has. close() waits for it (broadcasts sent by handleDisconnect at shutdown).
   */
  private lastPublish: Promise<unknown> | undefined;

  constructor(client: Redis | RedisClient, options: RedisWsAdapterOptions = {}) {
    this.channel = options.channel ?? 'bunavel:ws';

    if (typeof this.channel !== 'string' || this.channel === '')
      throw new TypeError('RedisWsAdapter: channel must be a non-empty string');

    this.logger = options.logger ?? consoleLogger;
    this.client = client as Redis;
  }

  async open(deliver: (topic: string, payload: string, compress: boolean) => void): Promise<void> {
    // A RedisModule client's subscriber comes from its factory: a duplicate() would copy its
    // idleTimeout, and a quiet channel would drop.
    const pubsub = new RedisPubSub('ws', this.client, subscriberFactories.get(this.client));

    pubsub.logger = this.logger;
    this.pubsub = pubsub;
    // A subscribe that fails (NOPERM on the channel...) closes what it opened: listen() rejects
    // and never calls close(), and a retry would leave this connection behind.
    await pubsub
      .subscribe(this.channel, (message) => {
        // `["<instance>","<topic>",0|1]\n<frame>`: the frame isn't re-encoded.
        const nl = message.indexOf('\n');
        let header: unknown;

        try {
          header = nl === -1 ? undefined : JSON.parse(message.slice(0, nl));
        } catch {}

        if (!Array.isArray(header) || typeof header[1] !== 'string') {
          this.logger.warn(`RedisWsAdapter: ignored a malformed message on "${this.channel}"`);

          return;
        }

        if (header[0] === this.instanceId) return;

        deliver(header[1], message.slice(nl + 1), header[2] === 1);
      })
      .catch(async (error: unknown) => {
        if (this.pubsub === pubsub) this.pubsub = undefined;

        await pubsub.close().catch(() => {});
        throw error;
      });
  }

  publish(topic: string, payload: string, compress: boolean): void {
    const header = JSON.stringify([this.instanceId, topic, compress ? 1 : 0]);
    const pubsub = this.pubsub;

    if (!pubsub) return;

    this.lastPublish = pubsub
      .publish(this.channel, `${header}\n${payload}`)
      .catch((error: unknown) => {
        this.logger.error(`RedisWsAdapter: publishing on "${this.channel}" failed`, error);
      });
  }

  async close(): Promise<void> {
    const pubsub = this.pubsub;
    const last = this.lastPublish;

    this.pubsub = undefined;
    this.lastPublish = undefined;

    // Before the app's client closes (RedisModule's onApplicationShutdown): sent, not dropped.
    // Bounded, so a Redis that stopped answering can't hold shutdown.
    if (last) {
      let timer: ReturnType<typeof setTimeout> | undefined;

      await Promise.race([last, new Promise((resolve) => (timer = setTimeout(resolve, FLUSH_MS)))]);
      clearTimeout(timer);
    }

    await pubsub?.close();
  }
}
