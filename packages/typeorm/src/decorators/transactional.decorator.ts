import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import type { TransactionalOptions } from '../interfaces/transaction-options.interface';
import { getTransactionHostToken } from '../typeorm.constants';

type AsyncMethod<This, A extends unknown[], R> = (this: This, ...args: A) => Promise<R>;

/**
 * Runs the method in a transaction of the data source (`'default'`, or the one named),
 * through its `TypeOrmTransactionHost`: `host.tx` and injected repositories use the
 * transaction anywhere the call reaches. A method called from inside another's transaction
 * joins it (`propagation: 'required'`); use `'nested'` for a savepoint, `'requiresNew'` for a
 * transaction of its own.
 *
 *   @Transactional({ isolationLevel: 'SERIALIZABLE' })
 *   async transfer(from: string, to: string, amount: number) { ... }
 *
 * The method must return a promise, and its class must be built by DI.
 */
export function Transactional(dataSourceOrOptions?: string | TransactionalOptions) {
  const options: TransactionalOptions =
    typeof dataSourceOrOptions === 'string'
      ? { dataSource: dataSourceOrOptions }
      : (dataSourceOrOptions ?? {});
  const token = getTransactionHostToken(options.dataSource);
  const { dataSource: _dataSource, ...txOptions } = options;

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
            `@Transactional() ${method}: no TypeOrmTransactionHost for "${options.dataSource ?? 'default'}"` +
              ' (is TypeOrmModule registered, and was this instance built by DI?)',
          ),
        );

      return host.withTransaction(txOptions, () => target.apply(this, args));
    };
  };
}
