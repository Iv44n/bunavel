import { inject, Injectable } from '@bunavel/core';
import type { CanActivate, Context, User } from '@bunavel/http';
import { IS_PUBLIC } from '../auth.constants';
import { Authenticator } from '../authenticator';
import { lookupUser } from '../user.resolver';
import { unauthorized } from '../utils/unauthorized.util';

/**
 * Requires a user unless the route is @Public(). Apply globally
 * (`app.useGlobalGuards(AuthGuard)`) or per controller with @UseGuards.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly authenticator = inject(Authenticator);

  /**
   * Returns a plain boolean (and throws a 401 synchronously) when the
   * authenticator is synchronous, so the route stays promise-free; a Promise otherwise.
   * Code that composes guards should handle both, e.g. `await guard.canActivate(ctx)`.
   */
  canActivate(ctx: Context): boolean | Promise<boolean> {
    // Resolved on public routes too, so they can personalize for a signed-in visitor.
    const user = lookupUser(ctx, this.authenticator);

    // lookupUser always hands back a native Promise when async.
    return user instanceof Promise ? user.then((u) => this.allow(ctx, u)) : this.allow(ctx, user);
  }

  private allow(ctx: Context, user: User | undefined): boolean {
    if (user === undefined && ctx.route.metadata.get(IS_PUBLIC) !== true)
      throw unauthorized(this.authenticator, ctx);

    return true;
  }
}
