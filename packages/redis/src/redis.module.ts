import { RedisClient, type RedisOptions as BunRedisOptions } from 'bun';
import { Module, type DynamicModule } from '@bunavel/core';
import { InjectionToken, type Token } from '@bunavel/core';
import { RedisPubSub, RedisPubSubExplorer, pubsubTokenFor } from './pubsub';

/**
 * Injection token AND type for the default connection: `inject(Redis)` returns
 * Bun's native Redis client.
 */
export interface Redis extends RedisClient {}
export abstract class Redis {}

export type RedisOptions = BunRedisOptions & {
  /** Defaults to REDIS_URL / VALKEY_URL / redis://localhost:6379 (Bun's defaults). */
  url?: string;
  /** Name a second connection; inject it with `inject(RedisModule.token('name'))`. */
  name?: string;
  /** Run PING at boot so a bad URL fails startup, not the first request. Default true. */
  verifyConnection?: boolean;
  /**
   * Max ms for the boot-time connection check and for `check()` (health). Default 5000;
   * 0 or Infinity disables it. Without a limit, Bun's reconnect backoff (20 retries) makes
   * both take ~30s to fail. Note it also bounds how long boot waits for Redis to come up.
   */
  healthTimeout?: number;
};

export interface RedisAsyncOptions {
  name?: string;
  inject?: Token[];
  useFactory: (...deps: never[]) => RedisOptions | Promise<RedisOptions>;
}

export type RedisHealth = {
  name: string;
  status: 'up' | 'down';
  latencyMs?: number;
  error?: string;
};

const tokens = new Map<string, InjectionToken<Redis>>();
function tokenFor(name: string | undefined): Token<Redis> {
  if (!name) return Redis;
  let t = tokens.get(name);
  if (!t) tokens.set(name, (t = new InjectionToken<Redis>(`Redis(${name})`)));
  return t;
}

const managerTokens = new Map<string, InjectionToken<RedisConnectionManager>>();
function managerTokenFor(name: string | undefined): InjectionToken<RedisConnectionManager> {
  const key = name ?? 'default';
  let t = managerTokens.get(key);
  if (!t)
    managerTokens.set(
      key,
      (t = new InjectionToken<RedisConnectionManager>(`RedisConnectionManager(${key})`)),
    );
  return t;
}

async function connect(options: RedisOptions): Promise<Redis> {
  const { url, name, verifyConnection = true, healthTimeout = 5000, ...clientOptions } = options;
  checkHealthTimeout(healthTimeout);
  const client = new RedisClient(url, clientOptions) as Redis;
  healthTimeouts.set(client, healthTimeout);
  // duplicate() would copy idleTimeout, and Bun never reconnects after it fires, so a quiet
  // pub/sub channel would drop and lose messages. Subscribers get a client without it.
  if (clientOptions.idleTimeout)
    subscriberFactories.set(
      client,
      () => new RedisClient(url, { ...clientOptions, idleTimeout: 0 }),
    );
  if (verifyConnection) {
    try {
      await withTimeout(client.ping(), healthTimeout);
    } catch (error) {
      client.close();
      throw new Error(
        `RedisModule: could not connect${name ? ` (${name})` : ''}: ${(error as Error).message}`,
        { cause: error },
      );
    }
  }
  return client;
}

/** Closes the client on shutdown and exposes a health check. One per connection. */
export class RedisConnectionManager {
  constructor(
    readonly name: string,
    private readonly client: Redis,
    private readonly healthTimeout = healthTimeouts.get(client) ?? 5000,
  ) {
    checkHealthTimeout(healthTimeout);
  }

  async check(): Promise<RedisHealth> {
    const start = performance.now();
    try {
      await withTimeout(this.client.ping(), this.healthTimeout);
      return { name: this.name, status: 'up', latencyMs: +(performance.now() - start).toFixed(2) };
    } catch (error) {
      return { name: this.name, status: 'down', error: (error as Error).message };
    }
  }

  onApplicationShutdown() {
    this.client.close();
  }
}

@Module({})
export class RedisModule {
  /** Token for a named connection registered with `forRoot({ name })`. */
  static token(name?: string): Token<Redis> {
    return tokenFor(name);
  }

  /** Health/lifecycle manager for a connection: `inject(RedisModule.manager())`. */
  static manager(name?: string): Token<RedisConnectionManager> {
    return managerTokenFor(name);
  }

  /** Pub/sub for a connection: `inject(RedisPubSub)`, or `inject(RedisModule.pubsub('name'))`. */
  static pubsub(name?: string): Token<RedisPubSub> {
    return pubsubTokenFor(name);
  }

  static forRoot(options: RedisOptions | string = {}): DynamicModule {
    const opts: RedisOptions = typeof options === 'string' ? { url: options } : options;
    return RedisModule.build(opts.name, { useFactory: () => connect(opts) });
  }

  static forRootAsync(options: RedisAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => RedisOptions | Promise<RedisOptions>;
    return RedisModule.build(options.name, {
      inject: options.inject,
      useFactory: async (...deps: unknown[]) =>
        connect({ name: options.name, ...(await factory(...deps)) }),
    });
  }

  private static build(
    name: string | undefined,
    factory: { useFactory: (...deps: never[]) => Promise<Redis>; inject?: Token[] },
  ): DynamicModule {
    const token = tokenFor(name);
    const managerToken = managerTokenFor(name);
    const pubsubToken = pubsubTokenFor(name);
    return {
      module: RedisModule,
      global: true,
      providers: [
        { provide: token, ...factory },
        {
          provide: managerToken,
          useFactory: (client: Redis) => new RedisConnectionManager(name ?? 'default', client),
          inject: [token],
        },
        // Opens no connection until the first subscribe().
        {
          provide: pubsubToken,
          useFactory: (client: Redis) =>
            new RedisPubSub(name ?? 'default', client, subscriberFactories.get(client)),
          inject: [token],
        },
        RedisPubSubExplorer,
      ],
      exports: [token, managerToken, pubsubToken],
    };
  }
}

const MAX_TIMER_MS = 2 ** 31 - 1;

function checkHealthTimeout(ms: unknown): void {
  if (typeof ms !== 'number' || Number.isNaN(ms) || ms < 0) {
    throw new Error(
      `RedisModule: healthTimeout must be a number of ms >= 0 (0 or Infinity disables it), got ${String(ms)}`,
    );
  }
}

/** healthTimeout per client, set by connect() and read by its connection manager. */
const healthTimeouts = new WeakMap<object, number>();

/** Subscriber-connection factory per client, set by connect() when the base sets idleTimeout. */
const subscriberFactories = new WeakMap<object, () => RedisClient>();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  // 0 disables; so does anything setTimeout can't hold (it would clamp >2^31-1 to 1ms and fire at once).
  if (!(ms > 0 && ms <= MAX_TIMER_MS)) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
