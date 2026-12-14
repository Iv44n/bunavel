import { inject } from 'bunavel';
import { WsException, type WsContext, type WsGuard } from 'bunavel/ws';
import { SessionsService } from '../../users/sessions.service';
import { SESSION_HASH, SIGNED_OUT_CLOSE_CODE } from '../chat.constants';

/**
 * Checks, on every message, that the session that opened the connection is still signed in.
 * The sign-out broadcast closes sockets at once; this catches the case it can't, a broadcast
 * an instance missed while it was disconnected from Redis.
 */
export class LiveSessionGuard implements WsGuard {
  private readonly sessions = inject(SessionsService);

  async canActivate(ctx: WsContext) {
    const hash = ctx.client.state.get(SESSION_HASH);

    if (typeof hash === 'string' && (await this.sessions.isLive(hash))) return true;

    ctx.client.close(SIGNED_OUT_CLOSE_CODE, 'Signed out');

    throw new WsException('Signed out');
  }
}
