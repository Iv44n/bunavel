import { inject } from '@bunavel/core';
import { ForbiddenException, type CanActivate, type Context } from '@bunavel/http';
import { Authenticator } from '../authenticator';
import { BetterAuthPermissions } from '../better-auth-permissions.service';
import { resolveUser } from '../user.resolver';
import { unauthorized } from '../utils/unauthorized.util';

export abstract class PermissionGuard implements CanActivate {
  protected readonly permissions = inject(BetterAuthPermissions);
  private readonly authenticator = inject(Authenticator);
  protected abstract check(ctx: Context): Promise<boolean>;

  async canActivate(ctx: Context): Promise<boolean> {
    if ((await resolveUser(ctx, this.authenticator)) === undefined)
      throw unauthorized(this.authenticator, ctx);

    if (!(await this.check(ctx))) throw new ForbiddenException('Missing permission');

    return true;
  }
}
