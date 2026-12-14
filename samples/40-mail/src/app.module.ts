import { Module, type DynamicModule } from 'bunavel';
import { MailModule, logTransport, type MailTransport } from 'bunavel/mail';
import { QueueModule } from 'bunavel/queue';
import { OrdersModule } from './orders/orders.module';
import { SignupModule } from './signup/signup.module';

export interface AppOptions {
  /** The default sender. */
  from?: string;
  /** Where mail goes. Default: logTransport(), which prints one line per message. */
  transport?: MailTransport;
  /** With a Redis URL, receipts are sent in the background through a BullMQ queue. */
  redisUrl?: string;
  /** Prefix of the queue's Redis keys. */
  queuePrefix?: string;
}

@Module({})
export class AppModule {
  static forRoot({
    from = 'Cats Shelter <hello@example.com>',
    transport = logTransport(),
    redisUrl,
    queuePrefix = 'sample-40',
  }: AppOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ...(redisUrl ? [QueueModule.forRoot({ connection: redisUrl, prefix: queuePrefix })] : []),
        MailModule.forRoot({
          from,
          transport,
          // Registers the `mail` queue and the processor that sends its jobs.
          ...(redisUrl && { queue: {} }),
        }),
        SignupModule,
        OrdersModule.forRoot({ queued: redisUrl !== undefined }),
      ],
    };
  }
}
