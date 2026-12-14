import { Module, type DynamicModule } from 'bunavel';
import { IdempotencyModule, memoryStore, redisStore } from 'bunavel/idempotency';
import { RedisModule } from 'bunavel/redis';
import { hours } from 'bunavel/throttler';
import { PaymentsModule } from './payments/payments.module';

export interface AppOptions {
  /** Keep keys in this Redis server, shared by every instance. Without it: process memory. */
  redisUrl?: string;
  /** Prepended to every Redis key, so apps sharing a Redis stay apart. */
  keyPrefix?: string;
}

@Module({})
export class AppModule {
  static forRoot({ redisUrl, keyPrefix = 'sample-48:' }: AppOptions = {}): DynamicModule {
    // Memory keys are per process: a retry that lands on another instance would charge again.
    if (!redisUrl && process.env.NODE_ENV === 'production')
      throw new Error(
        'Set REDIS_URL in production: idempotency keys must be shared by every instance',
      );

    const idempotency = redisUrl
      ? [
          RedisModule.forRoot(redisUrl),
          IdempotencyModule.forRoot({ store: redisStore({ prefix: keyPrefix }), ttl: hours(24) }),
        ]
      : [IdempotencyModule.forRoot({ store: memoryStore(), ttl: hours(24) })];

    return { module: AppModule, imports: [...idempotency, PaymentsModule] };
  }
}
