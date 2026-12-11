import { inject } from '@bunavel/core';
import { getTransactionHostToken } from '../prisma.constants';

/**
 * The `PrismaTransactionHost` of a client, on a field:
 *
 *   @InjectTransactionHost() private readonly host!: PrismaTransactionHost<PrismaClient>;
 *
 * Same as `inject(getTransactionHostToken<PrismaClient>(name))`.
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
