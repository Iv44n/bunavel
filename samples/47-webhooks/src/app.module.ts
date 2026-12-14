import { Module } from 'bunavel';
import { OutboxModule } from 'bunavel/outbox';
import { SqlModule } from 'bunavel/sql';
import { WebhooksModule } from 'bunavel/webhooks';
import { webhooksOptions } from './config/webhooks.config';
import { DatabaseModule } from './database/database.module';
import { OrdersModule } from './orders/orders.module';
import { PartnersModule } from './partners/partners.module';
import { PaymentsModule } from './payments/payments.module';

@Module({
  imports: [
    // Postgres, MySQL or SQLite: the outbox and the webhook store follow the connection.
    SqlModule.forRootAsync({
      useFactory: () => ({
        url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
      }),
    }),
    // Outgoing webhooks travel through the outbox; incoming ones are deduplicated by its inbox.
    OutboxModule.forRoot(),
    WebhooksModule.forRootAsync({ useFactory: webhooksOptions }),
    DatabaseModule,
    OrdersModule,
    PartnersModule,
    PaymentsModule,
  ],
})
export class AppModule {}
