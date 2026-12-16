import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { DrizzleModule } from 'bunavel/drizzle';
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
import { relations } from './database/db';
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
    // Drizzle runs on SqlModule's pool: one set of connections for both.
    DrizzleModule.forRoot({ sql: 'default', relations }),
    PasswordsModule.forRoot(),
    AuthModule.forRootAsync({
      imports: [AccountsModule],
      inject: [AccountsService],
      useFactory: (accounts: AccountsService) => ({
        authenticate: (ctx) => accounts.authenticate(ctx.headers.get('authorization')),
      }),
    }),
    // Webhook ids are deduplicated in the outbox's inbox table, on SqlModule's pool too. The
    // app publishes no outbox messages, so the relay stays off. Its tables come from the
    // migrations (drizzle/20261214173729_outbox/migration.sql), so boot only checks that they
    // exist.
    OutboxModule.forRoot({ relay: { enabled: false }, ensureSchema: false }),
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
})
export class AppModule {}
