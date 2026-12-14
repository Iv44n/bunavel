import { inject } from '@bunavel/core';
import { getDrizzleToken } from '../drizzle.constants';

/**
 * Injects a database into a field (bunavel has no constructor parameter decorators): the field
 * is set to the database when the class is built by DI.
 *
 *   class Users {
 *     @InjectDrizzle() private readonly db!: BunSQLDatabase<typeof schema>;
 *     @InjectDrizzle('analytics') private readonly analytics!: AnalyticsDb;
 *   }
 *
 * The field's annotation is its type. `inject(getDrizzleToken<Db>())` does the same in a
 * field initializer or constructor. Inside a `@Transactional()` call (or `withTransaction()`)
 * of its database, the injected database runs in that transaction.
 */
export function InjectDrizzle(name?: string) {
  return function <This, V>(_value: undefined, ctx: ClassFieldDecoratorContext<This, V>) {
    if (ctx.static)
      throw new TypeError(`@InjectDrizzle() can't be used on static field ${String(ctx.name)}`);

    return (): V => inject(getDrizzleToken<V>(name));
  };
}
