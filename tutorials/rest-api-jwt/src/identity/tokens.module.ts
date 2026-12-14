import { Module } from 'bunavel';
import { AppConfig } from '../config/app.config';
import { PgPool } from '../database/pg-pool';
import { createBetterAuth } from './better-auth';
import { BetterAuthErrors } from './better-auth-errors';
import { BETTER_AUTH } from './identity.constants';
import { RefreshTokensService } from './refresh-tokens.service';
import { TokensService } from './tokens.service';

@Module({
  providers: [
    {
      provide: BETTER_AUTH,
      inject: [AppConfig, PgPool],
      useFactory: (config: AppConfig, pool: PgPool) => createBetterAuth(config, pool),
    },
    RefreshTokensService,
    TokensService,
    BetterAuthErrors,
  ],
  exports: [BETTER_AUTH, TokensService, RefreshTokensService],
})
export class TokensModule {}
