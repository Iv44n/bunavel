import { Module } from 'bunavel';
import { AppConfig } from '../config/app.config';
import { PgPool } from '../database/pg-pool';
import { createBetterAuth } from './better-auth';
import { BetterAuthErrors } from './better-auth-errors';
import { GoogleIdTokenVerifier } from './google/google-id-token.verifier';
import { BETTER_AUTH } from './identity.constants';
import { RefreshTokensService } from './refresh-tokens.service';
import { TokensService } from './tokens.service';

@Module({
  providers: [
    GoogleIdTokenVerifier,
    {
      provide: BETTER_AUTH,
      inject: [AppConfig, PgPool, GoogleIdTokenVerifier],
      useFactory: (config: AppConfig, pool: PgPool, google: GoogleIdTokenVerifier) =>
        createBetterAuth(config, pool, google),
    },
    RefreshTokensService,
    TokensService,
    BetterAuthErrors,
  ],
  exports: [BETTER_AUTH, TokensService, RefreshTokensService, GoogleIdTokenVerifier],
})
export class TokensModule {}
