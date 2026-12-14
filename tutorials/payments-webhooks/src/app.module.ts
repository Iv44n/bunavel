import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { HealthModule, sqlCheck } from 'bunavel/health';
import { OutboxModule } from 'bunavel/outbox';
import { ScheduleModule } from 'bunavel/schedule';
import { SqlModule } from 'bunavel/sql';
import { ThrottlerModule } from 'bunavel/throttler';
import { WebhooksModule } from 'bunavel/webhooks';
import { AccountsModule } from './accounts/accounts.module';
import { AccountsService } from './accounts/accounts.service';
import { authRateLimit } from './accounts/auth-rate-limit';
import { CartModule } from './cart/cart.module';
import { databaseUrl } from './database/database-url';
import { SchemaService } from './database/schema.service';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { paymentsConfig } from './payments/payments.config';
import { ProductsModule } from './products/products.module';

@Module({
  imports: [
    // The factory runs at boot, so DATABASE_URL is read when the app starts.
    SqlModule.forRootAsync({
      useFactory: () => ({ url: databaseUrl() }),
    }),
    PasswordsModule.forRoot(),
    AuthModule.forRootAsync({
      imports: [AccountsModule],
      inject: [AccountsService],
      useFactory: (accounts: AccountsService) => ({
        authenticate: (ctx) => accounts.authenticate(ctx.headers.get('authorization')),
      }),
    }),
    // Webhook ids are deduplicated in the outbox's inbox table. The app publishes no outbox
    // messages, so the relay stays off; the tables are created at boot, like ours.
    OutboxModule.forRoot({ relay: { enabled: false }, ensureSchema: true }),
    WebhooksModule.forRootAsync({
      outgoing: false, // this app only receives webhooks
      useFactory: () => ({
        receivers: { payments: { scheme: 'standard', secret: paymentsConfig().webhookSecret } },
      }),
    }),
    ThrottlerModule.forRootAsync({ useFactory: () => authRateLimit() }),
    ScheduleModule.forRoot(), // runs OrderExpiryTask
    HealthModule.forRoot({ checks: [sqlCheck({ name: 'database' })] }),
    AccountsModule,
    ProductsModule,
    CartModule,
    OrdersModule,
    PaymentsModule,
  ],
  providers: [SchemaService],
})
export class AppModule {}
