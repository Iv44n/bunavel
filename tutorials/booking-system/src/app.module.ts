import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { HealthModule, sqlCheck } from 'bunavel/health';
import { SqlModule } from 'bunavel/sql';
import { ThrottlerModule } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { AccountsService } from './accounts/accounts.service';
import { authRateLimit } from './accounts/auth-rate-limit';
import { BookingsModule } from './bookings/bookings.module';
import { databaseUrl } from './database/database-url';
import { SchemaService } from './database/schema.service';
import { ResourcesModule } from './resources/resources.module';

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
    ThrottlerModule.forRootAsync({ useFactory: () => authRateLimit() }),
    HealthModule.forRoot({ checks: [sqlCheck({ name: 'database' })] }),
    AccountsModule,
    ResourcesModule,
    BookingsModule,
  ],
  providers: [SchemaService],
})
export class AppModule {}
