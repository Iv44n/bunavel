import { inject } from '@bunavel/core';
import { getPrismaToken } from '../prisma.constants';

/**
 * Injects a PrismaModule client on a field (bunavel has no constructor parameter decorators):
 * the field is set to the client when the class is built by DI.
 *
 *   class Users {
 *     @InjectPrisma() private readonly prisma!: PrismaClient;
 *     @InjectPrisma('analytics') private readonly analytics!: AnalyticsClient;
 *   }
 *
 * The field's annotation is its type. `inject(getPrismaToken<PrismaClient>())` does the same
 * in a field initializer or constructor. Inside a `@Transactional()` call (or
 * `withTransaction()`) of its client, the injected client runs in that transaction.
 */
export function InjectPrisma(name?: string) {
  return function <This, V>(_value: undefined, ctx: ClassFieldDecoratorContext<This, V>) {
    if (ctx.static)
      throw new TypeError(`@InjectPrisma() can't be used on static field ${String(ctx.name)}`);

    return (): V => inject(getPrismaToken<V>(name));
  };
}
