import { inject, Injectable } from '@bunavel/core';
import { SetMetadata, UnauthorizedException, UseGuards, type CanActivate, type Context } from '@bunavel/http';
import { Authenticator, resolveUser } from './authenticator';
import { Gate } from './gate';
import type { Ability, AbilityArgs } from './types';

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

  async canActivate(ctx: Context): Promise<boolean> {
    // Resolved on public routes too, so they can personalize for a signed-in visitor.
    const user = await resolveUser(ctx, this.authenticator);
    if (user === undefined && ctx.route.metadata.get(IS_PUBLIC) !== true) throw new UnauthorizedException();
    return true;
  }
}

/** Base for @Can(): one subclass per decorator use, so several can stack on a route. */
abstract class AbilityGuard implements CanActivate {
  private readonly gate = inject(Gate);
  private readonly authenticator = inject(Authenticator);
  abstract readonly ability: string;
  abstract readonly resolveArgs: ((ctx: Context) => unknown[] | Promise<unknown[]>) | undefined;

  async canActivate(ctx: Context): Promise<boolean> {
    // 401 before loading anything: an anonymous caller must not learn whether a resource exists.
    if ((await resolveUser(ctx, this.authenticator)) === undefined) throw new UnauthorizedException();
    const args = this.resolveArgs ? await this.resolveArgs(ctx) : [];
    await (this.gate.authorize as (ctx: Context, ability: string, ...args: unknown[]) => Promise<void>)(ctx, this.ability, ...args);
    return true;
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
type ResolverParam<A extends string> = unknown[] extends AbilityArgs<A>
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
