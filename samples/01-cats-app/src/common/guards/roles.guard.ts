import type { CanActivate, Context } from 'bunavel';
import { ROLES_KEY } from '../decorators/roles.decorator';

export class RolesGuard implements CanActivate {
  canActivate(ctx: Context): boolean {
    const roles = ctx.route.metadata.get(ROLES_KEY) as string[] | undefined;

    // No @Roles() on the route: anyone who got past AuthGuard may call it.
    if (!roles) return true;

    // Returning false answers 403 Forbidden.
    return ctx.user?.roles.some((role) => roles.includes(role)) ?? false;
  }
}
