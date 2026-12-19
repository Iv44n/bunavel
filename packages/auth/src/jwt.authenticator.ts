import { UnauthorizedException, type RequestContext, type User } from '@bunavel/http';
import type { AuthModuleOptions } from './interfaces/auth-module-options.interface';
import type { JwtAuthenticatorOptions, JwtPayload } from './interfaces/jwt-options.interface';
import { JWT_FAILURE } from './jwt.constants';
import { JwtError } from './jwt.error';
import type { JwtService } from './jwt.service';
import { bearerChallenge } from './utils/bearer-challenge.util';
import { bearerToken } from './utils/bearer-token.util';

/**
 * AuthModule options that authenticate with a JWT: `Authorization: Bearer <token>`, else the
 * `cookie` if one is named. A verified token becomes ctx.user (by default its payload with `id`
 * set to `sub`), so AuthGuard, @Public(), @Roles() and the Gate work as with any authenticator.
 *
 * A request without a token is anonymous. So is one whose token fails to verify, which keeps
 * @Public() routes open to it; on a protected route AuthGuard answers 401 with
 * `WWW-Authenticate: Bearer error="invalid_token", error_description="..."` (RFC 6750), and with
 * a bare `Bearer` challenge when there was no token at all. A remote key set that can't be
 * fetched is an error, not an anonymous request.
 *
 *   AuthModule.forRootAsync({
 *     inject: [JwtService],
 *     useFactory: (jwt: JwtService) => jwtAuthenticator(jwt, { cookie: 'access_token' }),
 *   })
 */
export function jwtAuthenticator<T = JwtPayload>(
  jwt: JwtService,
  options: JwtAuthenticatorOptions<T> = {},
): AuthModuleOptions {
  const { cookie, realm } = options;

  return {
    async authenticate(ctx: RequestContext) {
      const token =
        bearerToken(ctx.headers.get('authorization')) ??
        (cookie === undefined ? undefined : (ctx.cookies.get(cookie) ?? undefined));

      if (token === undefined || token === '') return null;

      let payload: T;

      try {
        payload = await jwt.verify<T>(token, options.verify);
      } catch (error) {
        if (!(error instanceof JwtError)) throw error;

        ctx.state.set(JWT_FAILURE, error);

        return null;
      }

      return options.toUser ? options.toUser(payload, ctx) : defaultUser(payload);
    },

    challenge(ctx: RequestContext) {
      const failure = ctx.state.get(JWT_FAILURE);

      if (failure instanceof JwtError)
        return realm === undefined
          ? failure
          : new JwtError(failure.code, failure.description, { realm, cause: failure });

      return new UnauthorizedException('Unauthorized', {
        headers: { 'WWW-Authenticate': bearerChallenge(realm) },
      });
    },
  };
}

/**
 * The claims stand in for the user. Nothing checks them against the app's registered user
 * type: give toUser (or a verify schema) to build a user of that shape.
 */
function defaultUser(payload: unknown): User {
  const claims = payload as JwtPayload;
  // Without a sub, an `id` claim (if any) is left as it is rather than overwritten.
  const user: unknown = claims.sub === undefined ? { ...claims } : { ...claims, id: claims.sub };

  return user as User;
}
