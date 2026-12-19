import { inject } from '@bunavel/core';
import type { CanActivate, Context, User } from '@bunavel/http';
import { AUTHORIZE_USER } from '../auth.constants';
import { Authenticator } from '../authenticator';
import { Gate } from '../gate.service';
import { lookupUser } from '../user.resolver';
import { isThenable } from '../utils/is-thenable.util';
import { unauthorized } from '../utils/unauthorized.util';

const NO_ARGS: unknown[] = [];
/** Captured at load, so a later spy or patch on Gate.prototype.authorize is detected and used. */
const STOCK_AUTHORIZE = Gate.prototype.authorize;

/** Base for @Can(): one subclass per decorator use, so several can stack on a route. */
export abstract class AbilityGuard implements CanActivate {
  private readonly gate = inject(Gate);
  private readonly authenticator = inject(Authenticator);
  abstract readonly ability: string;
  abstract readonly resolveArgs: ((ctx: Context) => unknown[] | Promise<unknown[]>) | undefined;

  // Each step stays synchronous unless it returns a promise (authenticator, args resolver, policy).
  canActivate(ctx: Context): boolean | Promise<boolean> {
    const user = lookupUser(ctx, this.authenticator);

    return user instanceof Promise
      ? user.then((u) => this.withUser(ctx, u))
      : this.withUser(ctx, user);
  }

  private withUser(ctx: Context, user: User | undefined): boolean | Promise<boolean> {
    // 401 before loading anything: an anonymous caller must not learn whether a resource exists.
    if (user === undefined) throw unauthorized(this.authenticator, ctx);

    const args: unknown = this.resolveArgs ? this.resolveArgs(ctx) : NO_ARGS;

    return isThenable(args)
      ? Promise.resolve(args).then((a) => this.authorize(ctx, user, a as unknown[]))
      : this.authorize(ctx, user, args as unknown[]);
  }

  private authorize(ctx: Context, user: User, args: unknown[]): boolean | Promise<boolean> {
    const gate = this.gate;
    // The stock Gate takes the synchronous path. A replaced or patched one (test double via
    // overrideProvider, a subclass overriding authorize, a spy on the prototype) gets its public
    // authorize() with the request context, exactly as before the fast path existed.
    const done =
      gate instanceof Gate && gate.authorize === STOCK_AUTHORIZE
        ? gate[AUTHORIZE_USER](user, this.ability, args)
        : (
            gate.authorize as (
              subject: Context,
              ability: string,
              ...rest: unknown[]
            ) => Promise<void>
          )(ctx, this.ability, ...args);

    return isThenable(done) ? Promise.resolve(done).then(() => true) : true;
  }
}
