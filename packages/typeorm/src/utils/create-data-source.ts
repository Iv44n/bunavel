import type { DataSourceOptions, EntityTarget, ObjectLiteral } from 'typeorm';
import { type Instrumentation, instrumentationHere } from '@bunavel/core/internal';
import { BunSqliteDriver } from '../drivers/bun-sqlite.driver';
import type { TypeOrmFactoryOptions } from '../interfaces/typeorm-async-options.interface';
import type { Registration } from './claim-name';
import { DataSource } from './peers';
import { traceQueries } from './query-spans';

export type DataSourceFactory = (options: DataSourceOptions) => DataSource | Promise<DataSource>;

/** A list or object map of classes (TypeORM's `MixedList`) as a list. */
function listOf(given: unknown): unknown[] {
  return Array.isArray(given) ? given : given ? Object.values(given) : [];
}

/**
 * TypeORM's options: this module's keys removed, entities and the SQLite driver filled in,
 * and a subscriber that gives queries spans (see traceQueries()) when `source` is set.
 */
export function dataSourceOptions(
  options: TypeOrmFactoryOptions,
  featureEntities: EntityTarget<ObjectLiteral>[],
  source?: () => Instrumentation | undefined,
): DataSourceOptions {
  const {
    autoLoadEntities,
    retryAttempts: _retryAttempts,
    retryDelay: _retryDelay,
    manualInitialization: _manualInitialization,
    acquireTimeout: _acquireTimeout,
    ...rest
  } = options;
  const typeorm = { ...rest } as DataSourceOptions & { driver?: unknown };

  if (autoLoadEntities) {
    // `entities` may be a list or an object map ({ User, Post }).
    const listed = listOf(rest.entities);
    const extra = featureEntities.filter((e) => !listed.includes(e));

    Object.assign(typeorm, { entities: [...listed, ...extra] });
  }

  if (typeorm.type === 'better-sqlite3' && typeorm.driver === undefined)
    typeorm.driver = BunSqliteDriver;

  if (source)
    Object.assign(typeorm, {
      subscribers: [...listOf(rest.subscribers), traceQueries(typeorm, source)],
    });

  return typeorm;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Builds the data source and initializes it (unless `manualInitialization`), retrying
 * `retryAttempts` times, so a bad URL fails boot naming the data source. When it fails, the
 * data sources the app already initialized are destroyed: the app never gets to close them.
 */
export async function createDataSource(
  options: TypeOrmFactoryOptions,
  registration: Registration,
  factory: DataSourceFactory = (o) => new DataSource(o),
): Promise<DataSource> {
  // Read before the first await loses the app being built.
  const source = instrumentationHere();

  try {
    const dataSource = await factory(dataSourceOptions(options, registration.entities(), source));

    if (!options.manualInitialization && !dataSource.isInitialized)
      await initialize(dataSource, options, registration.name);

    if (dataSource.isInitialized) registration.track(dataSource);

    return dataSource;
  } catch (error) {
    await registration.failBoot();
    throw error;
  }
}

async function initialize(dataSource: DataSource, options: TypeOrmFactoryOptions, name: string) {
  const attempts = options.retryAttempts ?? 0;

  for (let attempt = 0; ; attempt++) {
    try {
      return await dataSource.initialize();
    } catch (error) {
      if (attempt >= attempts)
        throw new Error(
          `TypeOrmModule: could not initialize the "${name}" data source: ${(error as Error).message}`,
          { cause: error },
        );

      await sleep(options.retryDelay ?? 3000);
    }
  }
}
