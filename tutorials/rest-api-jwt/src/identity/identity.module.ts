import { Module } from 'bunavel';
import { AuthModule } from 'bunavel/auth';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { AppConfig } from '../config/app.config';
import { IdentityController } from './identity.controller';
import { TokensModule } from './tokens.module';
import { TokensService } from './tokens.service';

@Module({
  imports: [
    TokensModule,
    // ctx.user comes from the access token; AuthGuard, @Public() and @Roles() read it.
    AuthModule.forRootAsync({
      imports: [TokensModule],
      inject: [TokensService],
      useFactory: (tokens: TokensService) => ({ authenticate: (ctx) => tokens.authenticate(ctx) }),
    }),
    // The limits ThrottlerGuard applies where it is used: the auth controllers.
    ThrottlerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        throttlers: [
          { name: 'credentials', ttl: minutes(1), limit: config.AUTH_RATE_LIMIT },
          { name: 'tokens', ttl: minutes(1), limit: config.TOKEN_RATE_LIMIT },
        ],
        trustProxy: config.TRUST_PROXY || false,
      }),
    }),
  ],
  controllers: [IdentityController],
  exports: [TokensModule],
})
export class IdentityModule {}
