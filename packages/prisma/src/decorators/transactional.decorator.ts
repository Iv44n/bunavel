import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import type { TransactionalOptions } from '../interfaces/transaction-options.interface';
import { getTransactionHostToken } from '../prisma.constants';

type AsyncMethod<This, A extends unknown[], R> = (this: This, ...args: A) => Promise<R>;

/**
 * Runs the method in an interactive transaction of the client (`'default'`, or the one
 * named), through its `PrismaTransactionHost`: `host.tx` is the transaction client anywhere
 * the call reaches. A method called from inside another's transaction joins it
 * (`propagation: 'required'`); use `'nested'` for a savepoint, `'requiresNew'` for a
 * transaction of its own.
 *
 *   @Transactional()
 *   async transfer(from: string, to: string, amount: number) {
 *     await this.accounts.debit(from, amount); // both use host.tx: one transaction
 *     await this.accounts.credit(to, amount);
 *   }
 *
 * The method must return a promise, and its class must be built by DI. `config` goes to
 * `$transaction(fn, config)`: `{ isolationLevel: 'Serializable', timeout: 10_000 }`.
 */
export function Transactional(connectionOrOptions?: string | TransactionalOptions) {
  const options: TransactionalOptions =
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
            `@Transactional() ${method}: no PrismaTransactionHost for "${options.connection ?? 'default'}"` +
              ' (is PrismaModule registered, and was this instance built by DI?)',
          ),
        );

      return host.withTransaction(txOptions, () => target.apply(this, args));
    };
  };
}
