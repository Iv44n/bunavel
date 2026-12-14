import { Injectable, inject, type CanActivate, type Context } from 'bunavel';
import { Logger } from 'bunavel/logger';

/**
 * Adds the caller's id to every later line of the request, the access line too. The id comes from
 * an x-user header here to keep the sample short: it is only a log field, and nothing trusts it.
 * In a real app, take it from the authenticated user instead.
 */
@Injectable()
export class UserGuard implements CanActivate {
  private readonly log = inject(Logger);

  canActivate(ctx: Context): boolean {
    const user = ctx.headers.get('x-user');

    if (user) this.log.assign({ userId: user });

    return true;
  }
}
