import { Module, type RequestContext } from 'bunavel';
import { AuthModule as BunavelAuthModule } from 'bunavel/auth';
import { APP_CONFIG } from '../config/config.constants';
import type { AppConfig } from '../config/app-config';
import { USER_ID } from './auth.constants';
import { MeController } from './me.controller';
import { Tokens } from './tokens.service';

/** The user behind `Authorization: Bearer <token>`, or null. Only `typ: 'user'` tokens are accepted. */
export function userFromToken(tokens: Tokens, ctx: RequestContext) {
  const [scheme, token] = (ctx.headers.get('authorization') ?? '').split(' ');

  if (scheme !== 'Bearer' || !token) return null;

  const verified = tokens.verify(token);

  if (!verified || verified.expired || verified.payload.typ !== 'user') return null;

  return USER_ID.test(verified.payload.sub) ? { id: verified.payload.sub } : null;
}

@Module({
  providers: [
    { provide: Tokens, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new Tokens(c.secret) },
  ],
  exports: [Tokens],
})
class TokensModule {}

/** Signed tokens, and `ctx.user` resolved from the bearer token on every request. */
@Module({
  imports: [
    TokensModule,
    BunavelAuthModule.forRootAsync({
      imports: [TokensModule],
      inject: [Tokens],
      useFactory: (tokens: Tokens) => ({ authenticate: (ctx) => userFromToken(tokens, ctx) }),
    }),
  ],
  controllers: [MeController],
  exports: [TokensModule],
})
export class AuthModule {}
