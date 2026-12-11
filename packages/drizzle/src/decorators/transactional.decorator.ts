import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import { getTransactionHostToken } from '../drizzle.constants';
import type { DrizzleDatabase, DrizzleTransactionConfigOf } from '../drizzle.types';
import type { TransactionalOptions } from '../interfaces/transaction-options.interface';

type AsyncMethod<This, A extends unknown[], R> = (this: This, ...args: A) => Promise<R>;

/**
 * Runs the method in a transaction of the database (`'default'`, or the one named), through
 * its `DrizzleTransactionHost`: `host.tx` is the transaction anywhere the call reaches. A
 * method called from inside another's transaction joins it (`propagation: 'required'`); use
 * `'nested'` for a savepoint, `'requiresNew'` for a transaction of its own.
 *
 *   @Transactional()
 *   async transfer(from: string, to: string, amount: number) {
 *     await this.accounts.debit(from, amount); // both use host.tx: one transaction
 *     await this.accounts.credit(to, amount);
 *   }
 *
 * The method must return a promise, and its class must be built by DI. `config` is typed
 * by the database type argument: `@Transactional<Db>({ config: { isolationLevel: ... } })`.
 */
export function Transactional<D = DrizzleDatabase>(
  connectionOrOptions?: string | TransactionalOptions<DrizzleTransactionConfigOf<D>>,
) {
  const options: TransactionalOptions<DrizzleTransactionConfigOf<D>> =
    typeof connectionOrOptions === 'string'
      ? { connection: connectionOrOptions }
      : (connectionOrOptions ?? {});
  const token = getTransactionHostToken(options.connection);
  const { connection: _connection, ...txOptions } = options;

  return function <This, A extends unknown[], R>(
    target: AsyncMethod<This, A, R>,
    ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
  ): AsyncMethod<This, A, R> {
    if (ctx.static)
      throw new TypeError(`@Transactional() can't be used on static method ${String(ctx.name)}`);

    const refs = new WeakMap<object, ModuleRef>();

    ctx.addInitializer(function (this: This) {
      // Built by the container: remember the app, and find its host on the first call.
      const ref = currentModuleRef();

      if (ref) refs.set(this as object, ref);
    });
    const method = String(ctx.name);

    return function (this: This, ...args: A): Promise<R> {
      const host = refs.get(this as object)?.get(token, { optional: true });

      if (!host)
        return Promise.reject(
          new Error(
            `@Transactional() ${method}: no DrizzleTransactionHost for "${options.connection ?? 'default'}"` +
              ' (is DrizzleModule registered, and was this instance built by DI?)',
          ),
        );

      return host.withTransaction(txOptions as never, () => target.apply(this, args));
    };
  };
}
