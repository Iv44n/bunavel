import type { ObjectLiteral, Repository } from 'typeorm';
import type { TypeOrmTransactionHost } from '../typeorm-transaction-host';

/**
 * A view of `repository` whose `manager` is `host.tx`: the transaction's manager inside
 * `withTransaction()` or a `@Transactional()` method, the data source's elsewhere. Every
 * repository method goes through `this.manager`, so an injected repository joins the
 * transaction in progress. `extend()` returns a view too, so custom repositories built from
 * it join as well. The data source's own (cached) repository is left as it is.
 */
export function transactionAware<R extends Repository<ObjectLiteral>>(
  repository: R,
  host: TypeOrmTransactionHost,
): R {
  return Object.create(repository, {
    manager: { get: () => host.tx, enumerable: true, configurable: true },
    extend: {
      value: (custom: object) =>
        transactionAware(repository.extend(custom as never) as Repository<ObjectLiteral>, host),
      configurable: true,
      writable: true,
    },
  }) as R;
}
