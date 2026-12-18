import { Module, type DynamicModule } from '@bunavel/core';
import type { Token } from '@bunavel/core';
import { instrumentationHere } from '@bunavel/core/internal';
import type { RedisAsyncOptions } from './interfaces/redis-async-options.interface';
import type { RedisOptions } from './interfaces/redis-options.interface';
import { RedisPubSub } from './pubsub/redis-pubsub';
import { RedisPubSubExplorer } from './pubsub/redis-pubsub.explorer';
import type { Redis } from './redis.constants';
import { connect, subscriberFactories } from './redis.providers';
import { RedisConnectionManager } from './redis-connection-manager';
import { managerTokenFor } from './utils/manager-token-for';
import { pubsubTokenFor } from './utils/pubsub-token-for';
import { tokenFor } from './utils/token-for';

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
      useFactory: async (...deps: unknown[]) => {
        // Read before the factory's first await loses the app being built.
        const source = instrumentationHere();

        return connect({ name: options.name, ...(await factory(...deps)) }, source);
      },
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
