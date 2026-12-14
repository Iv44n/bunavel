import { Module, type DynamicModule } from 'bunavel';
import { MailModule, type MailTransport } from 'bunavel/mail';
import { QueueModule } from 'bunavel/queue';
import { Redis, RedisModule } from 'bunavel/redis';
import { ScheduleModule } from 'bunavel/schedule';
import { RedisThrottlerStorage, ThrottlerModule, hours } from 'bunavel/throttler';
import { APP_URL, UNSUBSCRIBE_SECRET } from './app.constants';
import { DatabaseModule } from './database/database.module';
import { DigestModule } from './digest/digest.module';
import { UsersModule } from './users/users.module';

export interface AppOptions {
  appUrl: string;
  redisUrl: string;
  /** Prefix of every Redis key, so apps (and test runs) sharing a Redis stay apart. */
  queuePrefix: string;
  databasePath: string;
  from: string;
  transport: MailTransport;
  unsubscribeSecret: string;
  /** Proxies in front of the app, for the client IP rate limits count by. */
  trustProxy?: number;
}

@Module({})
export class AppModule {
  static forRoot(options: AppOptions): DynamicModule {
    return {
      module: AppModule,
      // Global, so APP_URL and UNSUBSCRIBE_SECRET can be injected in every module.
      global: true,
      imports: [
        QueueModule.forRoot({ connection: options.redisUrl, prefix: options.queuePrefix }),
        // queue: {} registers the `mail` queue and the worker that sends mailer.queue() messages.
        MailModule.forRoot({ from: options.from, transport: options.transport, queue: {} }),
        ScheduleModule.forRoot(),
        // 5 sign-ups an hour per IP, counted in Redis so every instance shares the count.
        ThrottlerModule.forRootAsync({
          imports: [RedisModule.forRoot(options.redisUrl)],
          inject: [Redis],
          useFactory: (redis: Redis) => ({
            throttlers: [{ ttl: hours(1), limit: 5 }],
            storage: new RedisThrottlerStorage(redis, {
              prefix: `${options.queuePrefix}:throttle:`,
            }),
            trustProxy: options.trustProxy ?? 0,
          }),
        }),
        DatabaseModule.forRoot(options.databasePath),
        UsersModule,
        DigestModule,
      ],
      providers: [
        { provide: APP_URL, useValue: options.appUrl },
        { provide: UNSUBSCRIBE_SECRET, useValue: options.unsubscribeSecret },
      ],
      exports: [APP_URL, UNSUBSCRIBE_SECRET],
    };
  }
}
