import { inject, Injectable } from '@bunavel/core';
import {
  ForbiddenException,
  UnauthorizedException,
  type CanActivate,
  type Context,
} from '@bunavel/http';
import type { SessionData } from './interfaces/module-options.interface';
import { SessionManager } from './session-manager';

const UPGRADE_SESSION = Symbol.for('bunavel:session:upgrade');

/**
 * Reads the session on a WebSocket gateway's upgrade request, so the connection knows who
 * opened it: put it on the gateway, then read it with `upgradeSession(client)`.
 *
 *   @WebSocketGateway('/chat')
 *   @UseGuards(SessionUpgradeGuard)
 *   class Chat {
 *     handleConnection(client: WsClient) {
 *       const userId = upgradeSession<{ userId: string }>(client)?.userId;
 *     }
 *   }
 *
 * The data is a read-only snapshot taken at the upgrade: it lives as long as the connection
 * and doesn't follow later changes, a logout included (close the sockets of a user who logs
 * out, or check `SessionManager.read(client.request)` again for sensitive messages). Extend
 * it with `required = true` to refuse upgrades without a session (401), and with `origins`
 * to accept only those browser origins (403 otherwise); the gateway's own `origin` option
 * (same host by default) already refuses cross-site upgrades.
 */
@Injectable()
export class SessionUpgradeGuard implements CanActivate {
  protected readonly manager = inject(SessionManager);
  protected readonly required: boolean = false;
  protected readonly origins: readonly string[] | undefined = undefined;

  async canActivate(ctx: Context): Promise<boolean> {
    if (this.origins !== undefined) {
      const origin = ctx.req.headers.get('origin');

      if (origin !== null && !this.origins.includes(origin))
        throw new ForbiddenException('Origin not allowed');
    }

    const data = await this.manager.read(ctx.req);

    if (data === undefined && this.required) throw new UnauthorizedException('No session');

    ctx.state.set(UPGRADE_SESSION, data === undefined ? undefined : Object.freeze(data));

    return true;
  }
}

/** The session SessionUpgradeGuard read when the connection opened (undefined without one). */
export function upgradeSession<T extends object = SessionData>(client: {
  state: Map<unknown, unknown>;
}): Readonly<Partial<T>> | undefined {
  return client.state.get(UPGRADE_SESSION) as Readonly<Partial<T>> | undefined;
}
