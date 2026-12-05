import { inject, Injectable } from '@bunavel/core';
import {
  ForbiddenException,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type Context,
  type User,
} from '@bunavel/http';
import { AUTH_OPTIONS } from './tokens';
import { Authenticator, isThenable, lookupUser } from './authenticator';
import { AUTHORIZE_USER, Gate } from './gate';
import type { Ability, AbilityArgs, Role } from './types';

const IS_PUBLIC = Symbol.for('bunavel:auth:public');

/** Skip AuthGuard's login requirement for a route or controller (ctx.user is still resolved if present). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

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

const NO_ARGS: unknown[] = [];
/** Captured at load, so a later spy or patch on Gate.prototype.authorize is detected and used. */
const STOCK_AUTHORIZE = Gate.prototype.authorize;

/** Base for @Can(): one subclass per decorator use, so several can stack on a route. */
abstract class AbilityGuard implements CanActivate {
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
    if (user === undefined) throw new UnauthorizedException();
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

type ArgsResolver<A extends string> = (ctx: Context) => AbilityArgs<A> | Promise<AbilityArgs<A>>;

/**
 * Authorize a route with the Gate: 401 without a user, 403 when denied.
 *
 *   @Can('dashboard.view')
 *   @Can('post.update', async (ctx) => [await posts.find(ctx.params.id)])
 *
 * Abilities that take arguments need a resolver for them.
 */
type ResolverParam<A extends string> =
  unknown[] extends AbilityArgs<A>
    ? [resolve?: ArgsResolver<A>] // untyped abilities: resolver optional
    : AbilityArgs<A> extends []
      ? []
      : [resolve: ArgsResolver<A>];

export function Can<A extends Ability>(ability: A, ...resolver: ResolverParam<A>) {
  const resolveArgs = resolver[0] as ((ctx: Context) => unknown[] | Promise<unknown[]>) | undefined;
  const guard = class extends AbilityGuard {
    readonly ability = ability;
    readonly resolveArgs = resolveArgs;
  };
  Object.defineProperty(guard, 'name', { value: `Can(${ability})` });
  return UseGuards(guard);
}

/** Default role lookup: `user.roles` (array), else `user.role` split on commas (Better Auth). */
function defaultRoles(user: User): readonly string[] {
  if (typeof user !== 'object' || user === null) return [];
  const { roles, role } = user as { roles?: unknown; role?: unknown };
  if (Array.isArray(roles) && roles.length > 0) {
    return roles.filter((r): r is string => typeof r === 'string');
  }
  if (typeof role === 'string') return role.split(',').map((r) => r.trim());
  if (Array.isArray(role)) return role.filter((r): r is string => typeof r === 'string');
  return [];
}

/** Base for @Roles(): one subclass per decorator use, so several can stack (all must pass). */
abstract class RolesGuard implements CanActivate {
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

/**
 * Require one of these roles (Nest's @Roles recipe): 401 without a user, 403 otherwise.
 * Roles come from the user your auth resolved (Better Auth's admin plugin: `user.role`);
 * stack two @Roles() to require both. On a class and a method both apply (Nest's recipe
 * lets the method's replace the class's). For organization roles use @HasPermission, and for
 * checks on a specific resource, @Can with a policy.
 *
 *   @Roles('admin')
 *   @Roles('admin', 'moderator')   // either
 */
export function Roles(...roles: [Role, ...Role[]]) {
  if (roles.length === 0) throw new Error('@Roles() needs at least one role');
  const guard = class extends RolesGuard {
    readonly roles = roles;
  };
  Object.defineProperty(guard, 'name', { value: `Roles(${roles.join(', ')})` });
  return UseGuards(guard);
}
