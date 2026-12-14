import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { ConfigModule } from 'bunavel/config';
import { Redis, RedisModule } from 'bunavel/redis';
import { ScheduleModule } from 'bunavel/schedule';
import { RedisThrottlerStorage, ThrottlerModule, minutes } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { ChatModule } from './chat/chat.module';
import { AppConfig } from './config/app.config';
import { RedisKeys } from './redis/redis-keys';
import { RedisKeysModule } from './redis/redis-keys.module';
import { SessionsService } from './users/sessions.service';
import { UsersModule } from './users/users.module';
import { bearerToken } from './users/utils/tokens';

@Module({
  imports: [
    ConfigModule.forRoot({ load: [AppConfig] }),
    RedisModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({ url: config.REDIS_URL }),
    }),
    RedisKeysModule,
    ScheduleModule.forRoot(),
    PasswordsModule.forRoot(),
    // HTTP routes: the session token in `Authorization: Bearer` becomes ctx.user.
    AuthModule.forRootAsync({
      imports: [UsersModule],
      inject: [SessionsService],
      useFactory: (sessions: SessionsService) => ({
        authenticate: async (ctx) => {
          const token = bearerToken(ctx.headers);

          return token ? (await sessions.findByToken(token))?.user : undefined;
        },
      }),
    }),
    // Counts in Redis, so the limits hold across every instance.
    ThrottlerModule.forRootAsync({
      inject: [AppConfig, Redis, RedisKeys],
      useFactory: (config: AppConfig, redis: Redis, keys: RedisKeys) => ({
        throttlers: [{ ttl: minutes(1), limit: config.AUTH_RATE_LIMIT }],
        storage: new RedisThrottlerStorage(redis, { prefix: keys.throttler() }),
        // Signed-in callers (tickets, WebSocket messages) count per user, the rest per IP.
        getTracker: (ctx) => ctx.user?.id,
        trustProxy: config.TRUST_PROXY || false,
      }),
    }),
    AccountsModule,
    ChatModule,
  ],
})
export class AppModule {}
