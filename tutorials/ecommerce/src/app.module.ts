import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { DrizzleModule } from 'bunavel/drizzle';
import { HealthModule, sqlCheck } from 'bunavel/health';
import { SqlModule } from 'bunavel/sql';
import { ThrottlerModule } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { AccountsService } from './accounts/accounts.service';
import { authRateLimit } from './accounts/auth-rate-limit';
import { CartModule } from './cart/cart.module';
import { databaseUrl } from './database/database-url';
import { dbSchema } from './database/db';
import { OrdersModule } from './orders/orders.module';
import { ProductsModule } from './products/products.module';

@Module({
  imports: [
    // The factory runs at boot, so DATABASE_URL is read when the app starts.
    SqlModule.forRootAsync({
      useFactory: () => ({ url: databaseUrl() }),
    }),
    // Drizzle runs on SqlModule's pool: one set of connections for both.
    DrizzleModule.forRoot({ sql: 'default', schema: dbSchema }),
    PasswordsModule.forRoot(),
    AuthModule.forRootAsync({
      imports: [AccountsModule],
      inject: [AccountsService],
      useFactory: (accounts: AccountsService) => ({
        authenticate: (ctx) => accounts.authenticate(ctx.headers.get('authorization')),
      }),
    }),
    ThrottlerModule.forRootAsync({ useFactory: () => authRateLimit() }),
    HealthModule.forRoot({ checks: [sqlCheck({ name: 'database' })] }),
    AccountsModule,
    ProductsModule,
    CartModule,
    OrdersModule,
  ],
})
export class AppModule {}
