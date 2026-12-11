import { inject } from '@bunavel/core';
import { getTransactionHostToken } from '../drizzle.constants';

/**
 * The `DrizzleTransactionHost` of a database, on a field:
 *
 *   @InjectTransactionHost() private readonly host!: DrizzleTransactionHost<Db>;
 *
 * Same as `inject(getTransactionHostToken<Db>(name))`.
 */
export function InjectTransactionHost(name?: string) {
  return function <This, V>(_value: undefined, ctx: ClassFieldDecoratorContext<This, V>) {
    if (ctx.static)
      throw new TypeError(
        `@InjectTransactionHost() can't be used on static field ${String(ctx.name)}`,
      );

    return (): V => inject(getTransactionHostToken(name)) as V;
  };
}
