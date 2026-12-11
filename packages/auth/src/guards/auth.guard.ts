import { inject, Injectable } from '@bunavel/core';
import { UnauthorizedException, type CanActivate, type Context, type User } from '@bunavel/http';
import { IS_PUBLIC } from '../auth.constants';
import { Authenticator } from '../authenticator';
import { lookupUser } from '../user.resolver';

/**
 * Requires a user unless the route is @Public(). Apply globally
 * (`app.useGlobalGuards(AuthGuard)`) or per controller with @UseGuards.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly authenticator = inject(Authenticator);

  /**
   * Returns a plain boolean (and throws UnauthorizedException synchronously) when the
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
      throw new UnauthorizedException();

    return true;
  }
}
