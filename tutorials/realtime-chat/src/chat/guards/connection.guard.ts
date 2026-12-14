import { UnauthorizedException, inject, type CanActivate, type Context } from 'bunavel';
import { SessionsService } from '../../users/sessions.service';
import { bearerToken } from '../../users/utils/tokens';
import { SESSION_HASH } from '../chat.constants';

/**
 * Runs on the WebSocket upgrade, an ordinary HTTP request: refusing it answers the handshake
 * with a 401 and no connection opens. Browsers pass a one-time `?ticket=`; other clients may
 * send their session token as `Authorization: Bearer`.
 */
export class ConnectionGuard implements CanActivate {
  private readonly sessions = inject(SessionsService);

  async canActivate(ctx: Context) {
    const ticket = new URL(ctx.req.url).searchParams.get('ticket');
    const token = bearerToken(ctx.headers);
    const session = ticket
      ? await this.sessions.redeemTicket(ticket)
      : token
        ? await this.sessions.findByToken(token)
        : undefined;

    if (!session) throw new UnauthorizedException('A valid ticket or token is required');

    // What the upgrade's guards set on ctx.user and ctx.state stays on the connection, as
    // client.user and client.state.
    ctx.user = session.user;
    ctx.state.set(SESSION_HASH, session.hash);

    return true;
  }
}
