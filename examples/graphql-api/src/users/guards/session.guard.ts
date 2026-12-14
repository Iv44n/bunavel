import { Injectable, UnauthorizedException, inject, type CanActivate } from 'bunavel';
import type { GqlExecutionContext } from 'bunavel/graphql';
import { ALLOW_ANONYMOUS } from '../decorators/allow-anonymous.decorator';
import { SessionsService } from '../sessions.service';
import { bearerToken } from '../utils/bearer-token';

/**
 * Puts the token's user on `ctx.user`, or refuses with UNAUTHENTICATED.
 *
 * It looks the session up on every operation, never caching the user on the connection: a
 * WebSocket can stay open for hours, and a token signed out (or expired) in the meantime must
 * stop working on it at once, not when the socket closes.
 */
@Injectable()
export class SessionGuard implements CanActivate<GqlExecutionContext> {
  private readonly sessions = inject(SessionsService);

  async canActivate(ctx: GqlExecutionContext): Promise<boolean> {
    const token = bearerToken(ctx);
    const user = token ? await this.sessions.findUser(token) : undefined;

    ctx.user = user;

    if (!user && ctx.route.metadata.get(ALLOW_ANONYMOUS) !== true) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
