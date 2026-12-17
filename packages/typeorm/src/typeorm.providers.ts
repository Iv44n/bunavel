import { InjectionToken, type Provider, type Token } from '@bunavel/core';
import type { EntityTarget, ObjectLiteral } from 'typeorm';
import type { TypeOrmFactoryOptions } from './interfaces/typeorm-async-options.interface';
import { TypeOrmConnectionManager } from './typeorm-connection-manager';
import { TypeOrmTransactionHost } from './typeorm-transaction-host';
import {
  DEFAULT_DATA_SOURCE,
  getConnectionManagerToken,
  getDataSourceToken,
  getEntityManagerToken,
  getOptionsToken,
  getRepositoryToken,
  getTransactionHostToken,
} from './typeorm.constants';
import { Registration } from './utils/claim-name';
import { featureEntities } from './entities-registry';
import { createDataSource, type DataSourceFactory } from './utils/create-data-source';
import { DataSource, EntityManager } from './utils/peers';
import { transactionAware } from './utils/transaction-aware-repository';

/** The tokens one data source exports (plus `DataSource` and `EntityManager` for the default). */
export function rootExports(name: string | undefined): Token[] {
  const tokens: Token[] = [
    getDataSourceToken(name),
    getEntityManagerToken(name),
    getTransactionHostToken(name),
    getConnectionManagerToken(name),
  ];

  if ((name ?? DEFAULT_DATA_SOURCE) === DEFAULT_DATA_SOURCE) tokens.push(DataSource, EntityManager);

  return tokens;
}

/** The providers of one data source. `options` resolves its (validated) options. */
export function rootProviders(
  name: string | undefined,
  options: Provider,
  factory?: DataSourceFactory,
): Provider[] {
  const label = name ?? DEFAULT_DATA_SOURCE;
  const dsToken = getDataSourceToken(name);
  // Not exported: built (in its module's context) before the data source, which injects it.
  const registration = new InjectionToken<Registration>(`TypeOrmRegistration(${label})`);
  const providers: Provider[] = [
    options,
    {
      provide: registration,
      useClass: class TypeOrmRegistration extends Registration {
        constructor() {
          super(label);
        }
      },
    },
    {
      provide: dsToken,
      useFactory: (opts: TypeOrmFactoryOptions, reg: Registration) =>
        createDataSource(opts, reg, factory),
      inject: [getOptionsToken(name), registration],
    },
    {
      provide: getEntityManagerToken(name),
      useFactory: (ds: DataSource) => ds.manager,
      inject: [dsToken],
    },
    {
      provide: getTransactionHostToken(name),
      useFactory: (ds: DataSource, opts: TypeOrmFactoryOptions) =>
        new TypeOrmTransactionHost(label, ds, { acquireTimeout: opts.acquireTimeout }),
      inject: [dsToken, getOptionsToken(name)],
    },
    {
      provide: getConnectionManagerToken(name),
      useFactory: (ds: DataSource) => new TypeOrmConnectionManager(label, ds),
      inject: [dsToken],
    },
  ];

  if (label === DEFAULT_DATA_SOURCE)
    providers.push(
      { provide: DataSource, useExisting: dsToken },
      { provide: EntityManager, useExisting: getEntityManagerToken(name) },
    );

  return providers;
}

/** One repository provider per entity, following the data source's transaction host. */
export function featureProviders(
  entities: EntityTarget<ObjectLiteral>[],
  dataSource: string | undefined,
): Provider[] {
  const repositories = entities.map((entity) => ({
    provide: getRepositoryToken(entity, dataSource),
    useFactory: (ds: DataSource, host: TypeOrmTransactionHost) =>
      transactionAware(
        ds.hasMetadata(entity) && ds.getMetadata(entity).treeType
          ? ds.getTreeRepository(entity)
          : ds.getRepository(entity),
        host,
      ),
    inject: [getDataSourceToken(dataSource), getTransactionHostToken(dataSource)],
  }));

  return [...repositories, featureEntities(entities, dataSource)];
}
