import type { WsContext, WsGuard } from 'bunavel/ws';
import type { Role } from '../../auth/interfaces/chat-user.interface';
import { ROLES } from '../decorators/roles.decorator';

/** Refuses a message unless the connection's user has one of the handler's `@Roles()`. */
export class RolesGuard implements WsGuard {
  canActivate(ctx: WsContext) {
    const roles = ctx.route.metadata.get(ROLES) as Role[] | undefined;

    if (!roles) return true;

    return ctx.user !== undefined && roles.includes(ctx.user.role);
  }
}
