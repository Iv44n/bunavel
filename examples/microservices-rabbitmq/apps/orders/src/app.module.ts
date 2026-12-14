import { Module } from 'bunavel';
import { AuthModule } from 'bunavel/auth';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { bearerAuthenticator, loadUsers } from './auth/auth.config';
import { OrdersModule } from './orders/orders.module';

@Module({
  imports: [
    // Read when the app starts, so tests can set API_TOKENS first.
    AuthModule.forRootAsync({
      useFactory: () => ({ authenticate: bearerAuthenticator(loadUsers()) }),
    }),
    // 120 requests a minute per signed-in customer; placing orders lowers it.
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: minutes(1), limit: 120 }],
      getTracker: (ctx) => ctx.user?.id,
    }),
    OrdersModule,
  ],
})
export class AppModule {}
