import { InjectionToken } from '@bunavel/core';
import type { DataSource, EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import type { TypeOrmConnectionManager } from './typeorm-connection-manager';
import type { TypeOrmTransactionHost } from './typeorm-transaction-host';

/** The name of the data source registered without one. */
export const DEFAULT_DATA_SOURCE = 'default';

function tokenCache<T>(label: string): (name?: string) => InjectionToken<T> {
  const tokens = new Map<string, InjectionToken<T>>();

  return (name = DEFAULT_DATA_SOURCE) => {
    let t = tokens.get(name);

    if (!t) tokens.set(name, (t = new InjectionToken<T>(`${label}(${name})`)));

    return t;
  };
}

const dataSourceTokens = tokenCache<DataSource>('DataSource');
const managerTokens = tokenCache<EntityManager>('EntityManager');
const hostTokens = tokenCache<TypeOrmTransactionHost>('TypeOrmTransactionHost');
const connectionManagerTokens = tokenCache<TypeOrmConnectionManager>('TypeOrmConnectionManager');
const optionsTokens = tokenCache<unknown>('TypeOrmModuleOptions');
const repositoryTokens = new Map<unknown, Map<string, InjectionToken<unknown>>>();

/** The token of a data source: `inject(getDataSourceToken('analytics'))`. */
export function getDataSourceToken(name?: string): InjectionToken<DataSource> {
  return dataSourceTokens(name);
}

/** The token of a data source's `EntityManager` (`dataSource.manager`). */
export function getEntityManagerToken(name?: string): InjectionToken<EntityManager> {
  return managerTokens(name);
}

/** The `TypeOrmTransactionHost` of a data source. */
export function getTransactionHostToken(name?: string): InjectionToken<TypeOrmTransactionHost> {
  return hostTokens(name);
}

/** The connection manager of a data source (lifecycle and health). */
export function getConnectionManagerToken(name?: string): InjectionToken<TypeOrmConnectionManager> {
  return connectionManagerTokens(name);
}

/**
 * The token of an entity's repository in a data source, registered by
 * `TypeOrmModule.forFeature([User])`: `inject(getRepositoryToken(User))`.
 */
export function getRepositoryToken<E extends ObjectLiteral>(
  entity: EntityTarget<E>,
  dataSource?: string,
): InjectionToken<Repository<E>> {
  const name = dataSource ?? DEFAULT_DATA_SOURCE;
  let byName = repositoryTokens.get(entity);

  if (!byName) repositoryTokens.set(entity, (byName = new Map()));

  let token = byName.get(name);

  if (!token) {
    token = new InjectionToken(`Repository(${entityName(entity)}, ${name})`);
    byName.set(name, token);
  }

  return token as InjectionToken<Repository<E>>;
}

/** @internal The resolved options of a data source (forRootAsync's factory result). */
export function getOptionsToken(name?: string): InjectionToken<unknown> {
  return optionsTokens(name);
}

/** An entity's name for messages: a class's, an `EntitySchema`'s, or the string. */
export function entityName(entity: unknown): string {
  if (typeof entity === 'string') return entity;

  if (typeof entity === 'function') return entity.name;

  const schema = (entity as { options?: { name?: string } }).options;

  return schema?.name ?? String(entity);
}
