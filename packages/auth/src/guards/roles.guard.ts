import { inject } from '@bunavel/core';
import {
  ForbiddenException,
  UnauthorizedException,
  type CanActivate,
  type Context,
  type User,
} from '@bunavel/http';
import { AUTH_OPTIONS } from '../auth.constants';
import { Authenticator } from '../authenticator';
import { lookupUser } from '../user.resolver';
import { defaultRoles } from '../utils/default-roles.util';
import { isThenable } from '../utils/is-thenable.util';

/** Base for @Roles(): one subclass per decorator use, so several can stack (all must pass). */
export abstract class RolesGuard implements CanActivate {
  private readonly authenticator = inject(Authenticator);
  // Optional: an app may provide its own Authenticator without AuthModule.forRoot().
  private readonly options = inject(AUTH_OPTIONS, { optional: true });
  abstract readonly roles: readonly string[];

  canActivate(ctx: Context): boolean | Promise<boolean> {
    const user = lookupUser(ctx, this.authenticator);

    return user instanceof Promise ? user.then((u) => this.check(u)) : this.check(user);
  }

  private check(user: User | undefined): boolean {
    if (user === undefined) throw new UnauthorizedException();

    // Called as a method, so an options object (or service) can use `this`.
    const result: unknown = this.options?.roles ? this.options.roles(user) : defaultRoles(user);

    if (isThenable(result)) {
      throw new Error('AuthModule roles() must be synchronous: return the roles, not a promise');
    }

    // Anything but an array denies: a string would make includes() a substring test.
    const held: readonly string[] = Array.isArray(result) ? result : [];

    if (!this.roles.some((r) => held.includes(r))) throw new ForbiddenException('Missing role');

    return true;
  }
}
