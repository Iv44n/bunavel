import { UseGuards, type Context } from '@bunavel/http';
import type { Ability, AbilityArgs } from '../auth.types';
import { AbilityGuard } from '../guards/ability.guard';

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
