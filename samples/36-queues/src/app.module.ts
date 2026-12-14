import { Module, type DynamicModule } from 'bunavel';
import { QueueModule } from 'bunavel/queue';
import { EmailsModule } from './emails/emails.module';
import { StatsModule } from './stats/stats.module';

export interface AppOptions {
  /** Defaults to REDIS_URL, else redis://localhost:6379. */
  redisUrl?: string;
  /** Redis key prefix, so apps sharing a Redis stay apart. */
  prefix?: string;
  /** Wait between the tries of a failing job. */
  backoffMs?: number;
}

@Module({})
export class AppModule {
  static forRoot({
    redisUrl,
    prefix = 'sample-36',
    backoffMs = 1000,
  }: AppOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        QueueModule.forRoot({
          connection: redisUrl,
          prefix,
          // Every job gets three tries, a fixed wait apart, and is kept for a while once settled.
          defaultJobOptions: {
            attempts: 3,
            backoff: { type: 'fixed', delay: backoffMs },
            removeOnComplete: { age: 3600 },
            removeOnFail: { age: 24 * 3600 },
          },
        }),
        EmailsModule,
        StatsModule,
      ],
    };
  }
}
