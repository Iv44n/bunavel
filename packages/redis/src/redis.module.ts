import { RedisClient, type RedisOptions as BunRedisOptions } from 'bun';
import { Module, type DynamicModule } from '@bunavel/core';
import { InjectionToken, type Token } from '@bunavel/core';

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
};

export interface RedisAsyncOptions {
  name?: string;
  inject?: Token[];
  useFactory: (...deps: never[]) => RedisOptions | Promise<RedisOptions>;
}

export type RedisHealth = { name: string; status: 'up' | 'down'; latencyMs?: number; error?: string };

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
  if (!t) managerTokens.set(key, (t = new InjectionToken<RedisConnectionManager>(`RedisConnectionManager(${key})`)));
  return t;
}

async function connect(options: RedisOptions): Promise<Redis> {
  const { url, name, verifyConnection = true, ...clientOptions } = options;
  const client = new RedisClient(url, clientOptions) as Redis;
  if (verifyConnection) {
    try {
      await client.ping();
    } catch (error) {
      client.close();
      throw new Error(`RedisModule: could not connect${name ? ` (${name})` : ''}: ${(error as Error).message}`, { cause: error });
    }
  }
  return client;
}

/** Closes the client on shutdown and exposes a health check. One per connection. */
export class RedisConnectionManager {
  constructor(
    readonly name: string,
    private readonly client: Redis,
  ) {}

  async check(): Promise<RedisHealth> {
    const start = performance.now();
    try {
      await this.client.ping();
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

  static forRoot(options: RedisOptions | string = {}): DynamicModule {
    const opts: RedisOptions = typeof options === 'string' ? { url: options } : options;
    return RedisModule.build(opts.name, { useFactory: () => connect(opts) });
  }

  static forRootAsync(options: RedisAsyncOptions): DynamicModule {
    const factory = options.useFactory as (...deps: unknown[]) => RedisOptions | Promise<RedisOptions>;
    return RedisModule.build(options.name, {
      inject: options.inject,
      useFactory: async (...deps: unknown[]) => connect({ name: options.name, ...(await factory(...deps)) }),
    });
  }

  private static build(
    name: string | undefined,
    factory: { useFactory: (...deps: never[]) => Promise<Redis>; inject?: Token[] },
  ): DynamicModule {
    const token = tokenFor(name);
    const managerToken = managerTokenFor(name);
    return {
      module: RedisModule,
      global: true,
      providers: [
        { provide: token, ...factory },
        { provide: managerToken, useFactory: (client: Redis) => new RedisConnectionManager(name ?? 'default', client), inject: [token] },
      ],
      exports: [token, managerToken],
    };
  }
}
