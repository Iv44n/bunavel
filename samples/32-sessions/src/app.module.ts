import { Module, type DynamicModule } from 'bunavel';
import { RedisModule } from 'bunavel/redis';
import { SessionModule } from 'bunavel/session';
import { AccountModule } from './account/account.module';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { sessionConfig, sessionOptions, type SessionConfig } from './session.config';

@Module({})
export class AppModule {
  /** The app, with sessions in memory or, with `redisUrl`, in Redis. */
  static forRoot(config: SessionConfig = sessionConfig()): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ...(config.redisUrl ? [RedisModule.forRoot(config.redisUrl)] : []),
        // Global: its middleware runs on every route, before guards.
        SessionModule.forRoot(sessionOptions(config)),
        AuthModule,
        CartModule,
        AccountModule,
      ],
    };
  }
}
