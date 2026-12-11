import { inject, type Token } from '@bunavel/core';
import type { EntityTarget, ObjectLiteral } from 'typeorm';
import {
  getDataSourceToken,
  getEntityManagerToken,
  getRepositoryToken,
  getTransactionHostToken,
} from '../typeorm.constants';

/** A field decorator that sets the field to `token`'s provider when DI builds the class. */
function injectField(what: string, token: () => Token<unknown>) {
  return function <This, V>(_value: undefined, ctx: ClassFieldDecoratorContext<This, V>) {
    if (ctx.static)
      throw new TypeError(`@${what}() can't be used on static field ${String(ctx.name)}`);

    return (): V => inject(token()) as V;
  };
}

/**
 * The repository of `entity` (registered with `TypeOrmModule.forFeature([entity])`), on a
 * field. It joins the data source's transaction in progress.
 *
 *   @InjectRepository(User) private readonly users!: Repository<User>;
 */
export function InjectRepository(entity: EntityTarget<ObjectLiteral>, dataSource?: string) {
  return injectField('InjectRepository', () => getRepositoryToken(entity, dataSource));
}

/** A data source, on a field: `@InjectDataSource('analytics') ds!: DataSource`. */
export function InjectDataSource(dataSource?: string) {
  return injectField('InjectDataSource', () => getDataSourceToken(dataSource));
}

/**
 * A data source's `EntityManager` (`dataSource.manager`, outside any transaction), on a
 * field. Inside a transaction use the host's `tx`.
 */
export function InjectEntityManager(dataSource?: string) {
  return injectField('InjectEntityManager', () => getEntityManagerToken(dataSource));
}

/** A data source's `TypeOrmTransactionHost`, on a field. */
export function InjectTransactionHost(dataSource?: string) {
  return injectField('InjectTransactionHost', () => getTransactionHostToken(dataSource));
}
