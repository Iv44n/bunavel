import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import type { TransactionalOptions } from '../interfaces/transaction-options.interface';
import { getTransactionHostToken } from '../mongoose.constants';

type AsyncMethod<This, A extends unknown[], R> = (this: This, ...args: A) => Promise<R>;

/**
 * Runs the method in a transaction of the connection (`'default'`, or the one named), through
 * its `MongooseTransactionHost`: `host.session` is the transaction's session anywhere the call
 * reaches, and the connection's models use it. A method called from inside another's
 * transaction joins it (`propagation: 'required'`); `'requiresNew'` runs one of its own.
 *
 *   @Transactional({ options: { writeConcern: { w: 'majority' } } })
 *   async adopt(catId: string, ownerId: string) { ... }
 *
 * The method must return a promise, and its class must be built by DI. The driver may retry
 * it on a transient error.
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
      const ref = currentModuleRef();

      if (ref) refs.set(this as object, ref);
    });
    const method = String(ctx.name);

    return function (this: This, ...args: A): Promise<R> {
      const host = refs.get(this as object)?.get(token, { optional: true });

      if (!host)
        return Promise.reject(
          new Error(
            `@Transactional() ${method}: no MongooseTransactionHost for "${options.connection ?? 'default'}"` +
              ' (is MongooseModule registered, and was this instance built by DI?)',
          ),
        );

      return host.withTransaction(txOptions, () => target.apply(this, args));
    };
  };
}
