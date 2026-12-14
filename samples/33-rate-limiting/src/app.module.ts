import { Module, type Application, type DynamicModule } from 'bunavel';
import { Redis, RedisModule } from 'bunavel/redis';
import {
  MemoryThrottlerStorage,
  RedisThrottlerStorage,
  ThrottlerGuard,
  ThrottlerModule,
} from 'bunavel/throttler';
import { AuthModule } from './auth/auth.module';
import { CatsModule } from './cats/cats.module';
import { HealthModule } from './health/health.module';
import { rateLimitConfig, throttlerOptions, type RateLimitConfig } from './rate-limit.config';

@Module({})
export class AppModule {
  /** The app, counting in memory or, with `redisUrl`, in Redis shared by every instance. */
  static forRoot(config: RateLimitConfig = rateLimitConfig()): DynamicModule {
    const throttler = config.redisUrl
      ? ThrottlerModule.forRootAsync({
          imports: [RedisModule.forRoot(config.redisUrl)],
          inject: [Redis],
          useFactory: (redis: Redis) => ({
            ...throttlerOptions(config),
            storage: new RedisThrottlerStorage(redis, { prefix: 'sample_33_throttler:' }),
          }),
        })
      : ThrottlerModule.forRoot({
          ...throttlerOptions(config),
          storage: new MemoryThrottlerStorage({ maxKeys: 50_000 }),
        });

    return {
      module: AppModule,
      imports: [throttler, AuthModule, CatsModule, HealthModule],
    };
  }
}

/** App-wide setup shared by main.ts and the tests: every route is limited unless skipped. */
export function configureApp(app: Application): Application {
  app.useGlobalGuards(ThrottlerGuard);

  return app;
}
