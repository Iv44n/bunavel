import type { Token } from '@bunavel/core';
import { RedisClient } from 'bun';
import type { RedisTransportOptions } from '../../interfaces/microservice-options.interface';
import { REDIS_DEFAULT_URL } from '../../microservices.constants';

/** What the Redis transports use of `@bunavel/redis`'s RedisPubSub. */
export interface PubSub {
  publish(channel: string, message: string): Promise<number>;
  subscribe(
    channel: string,
    handler: (message: string, channel: string) => void,
  ): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

/** A publisher and a subscriber for one transport. `release()` closes what the transport opened. */
export interface RedisConnection {
  pubsub: PubSub;
  /** The client `pubsub` publishes on. */
  client: RedisClient;
  /** Opened by the transport (not a RedisModule connection it borrows). */
  owned: boolean;
  release(): Promise<void>;
}

/** Looks up a provider of the app (a RedisModule connection), or undefined. */
export type Resolve = <T>(token: Token<T>) => T | undefined;

interface RedisPackage {
  RedisPubSub: new (name: string, client: RedisClient) => PubSub;
  RedisModule: { pubsub(name?: string): Token<PubSub>; token(name?: string): Token<RedisClient> };
}

async function loadRedis(): Promise<RedisPackage> {
  try {
    // An optional peer: only the Redis transport needs it.
    // @ts-ignore optional peer, may not be installed
    return (await import('@bunavel/redis')) as RedisPackage;
  } catch (error) {
    throw new Error('The Redis transport needs @bunavel/redis: install it', { cause: error });
  }
}

/** `url`, else one built from Nest-style host/port/username/password/db, else Bun's default. */
export function redisUrl(options: RedisTransportOptions): string {
  if (options.url) return options.url;
  if (!options.host && !options.port)
    return process.env.REDIS_URL ?? process.env.VALKEY_URL ?? REDIS_DEFAULT_URL;
  const auth = options.password
    ? `${encodeURIComponent(options.username ?? '')}:${encodeURIComponent(options.password)}@`
    : '';
  const db = options.db ? `/${options.db}` : '';
  return `redis://${auth}${options.host ?? 'localhost'}:${options.port ?? 6379}${db}`;
}

/**
 * Pub/sub through `@bunavel/redis`'s RedisPubSub: a dedicated subscriber connection (made
 * with Bun's `duplicate()`), resubscribed after reconnects, and publishing on the main
 * client. With `connection`, the app's RedisModule connection is reused and left open.
 */
export async function openRedis(
  options: RedisTransportOptions,
  resolve: Resolve | undefined,
  label: string,
): Promise<RedisConnection> {
  const { RedisPubSub, RedisModule } = await loadRedis();
  if (options.connection !== undefined) {
    const name = options.connection === 'default' ? undefined : options.connection;
    const pubsub = resolve?.(RedisModule.pubsub(name));
    const client = resolve?.(RedisModule.token(name));
    if (!pubsub || !client)
      throw new Error(
        `${label}: RedisModule connection "${options.connection}" is not registered (RedisModule.forRoot())`,
      );
    return { pubsub, client, owned: false, release: async () => {} };
  }
  const {
    url: _url,
    host: _host,
    port: _port,
    username: _username,
    password: _password,
    db: _db,
    connection: _connection,
    ...clientOptions
  } = options;
  const client = new RedisClient(redisUrl(options), clientOptions);
  try {
    // Connected now, so an unreachable Redis fails here rather than on the first publish.
    await client.connect();
  } catch (error) {
    client.close();
    throw error;
  }
  const pubsub = new RedisPubSub(label, client);
  return {
    pubsub,
    client,
    owned: true,
    release: async () => {
      await pubsub.close();
      client.close();
    },
  };
}
