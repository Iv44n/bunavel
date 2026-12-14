import { UnauthorizedException, inject, type CanActivate, type Context } from 'bunavel';
import { UsersService } from './users.service';

/**
 * Guards the WebSocket upgrade, an ordinary HTTP request: a refusal answers the handshake with a
 * 401 and no connection opens. Browsers can't set headers on a handshake, so a `?token=` query
 * parameter works too.
 */
export class AuthGuard implements CanActivate {
  private readonly users = inject(UsersService);

  canActivate(ctx: Context) {
    const header = ctx.headers.get('authorization');
    const token = header?.startsWith('Bearer ')
      ? header.slice('Bearer '.length)
      : new URL(ctx.req.url).searchParams.get('token');
    const user = this.users.findByToken(token);

    if (!user) throw new UnauthorizedException('A valid token is required');

    // What the upgrade's guards set on ctx.user stays on the connection: client.user.
    ctx.user = user;

    return true;
  }
}
