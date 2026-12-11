import { Module, type DynamicModule, type Provider, type Token } from '@bunavel/core';
import type { EntityTarget, ObjectLiteral } from 'typeorm';
import type {
  TypeOrmFactoryOptions,
  TypeOrmModuleAsyncOptions,
  TypeOrmOptionsFactory,
} from './interfaces/typeorm-async-options.interface';
import type { TypeOrmModuleOptions } from './interfaces/typeorm-module-options.interface';
import { DEFAULT_DATA_SOURCE, getOptionsToken, getRepositoryToken } from './typeorm.constants';
import { featureProviders, rootExports, rootProviders } from './typeorm.providers';
import { validateOptions } from './utils/validate-options';

/**
 * TypeORM data sources as providers:
 *
 *   TypeOrmModule.forRoot({ type: 'postgres', url: process.env.DATABASE_URL, autoLoadEntities: true }),
 *   TypeOrmModule.forRoot({ name: 'cache', type: 'better-sqlite3', database: 'cache.db' }), // bun:sqlite
 *   TypeOrmModule.forFeature([User, Post]), // @InjectRepository(User)
 *
 * The data sources are global; a `forFeature()` module exports its repositories to the module
 * that imports it.
 */
@Module({})
export class TypeOrmModule {
  static forRoot(options: TypeOrmModuleOptions): DynamicModule {
    const where = `TypeOrmModule.forRoot(${options?.name ?? DEFAULT_DATA_SOURCE})`;
    const { name, ...rest } = validateOptions(options, where);

    return TypeOrmModule.root(name, { provide: getOptionsToken(name), useValue: rest });
  }

  static forRootAsync(options: TypeOrmModuleAsyncOptions): DynamicModule {
    const { name, imports, dataSourceFactory } = options;
    const where = `TypeOrmModule.forRootAsync(${name ?? DEFAULT_DATA_SOURCE})`;
    const { factory, inject, extra } = asyncFactory(options, where);
    const resolve = async (...deps: unknown[]) => validateOptions(await factory(...deps), where);
    const module = TypeOrmModule.root(
      name,
      { provide: getOptionsToken(name), useFactory: resolve, inject },
      dataSourceFactory,
    );

    return { ...module, providers: [...extra, ...(module.providers ?? [])], imports };
  }

  /**
   * Repositories for `entities` in a data source (`'default'`, or the one named), injected
   * with `@InjectRepository(Entity)` or `inject(getRepositoryToken(Entity))`. They join the
   * data source's transaction in progress. With `autoLoadEntities`, the entities are added
   * to the data source too.
   */
  static forFeature(entities: EntityTarget<ObjectLiteral>[], dataSource?: string): DynamicModule {
    return {
      module: TypeOrmModule,
      providers: featureProviders(entities, dataSource),
      exports: entities.map((e) => getRepositoryToken(e, dataSource)),
    };
  }

  private static root(
    name: string | undefined,
    options: Provider,
    factory?: TypeOrmModuleAsyncOptions['dataSourceFactory'],
  ): DynamicModule {
    return {
      module: TypeOrmModule,
      global: true,
      providers: rootProviders(name, options, factory),
      exports: rootExports(name),
    };
  }
}

type OptionsFactory = (
  ...deps: unknown[]
) => TypeOrmFactoryOptions | Promise<TypeOrmFactoryOptions>;

/** The three forRootAsync forms, as one factory plus the providers it needs. */
function asyncFactory(
  options: TypeOrmModuleAsyncOptions,
  where: string,
): { factory: OptionsFactory; inject: Token[]; extra: Provider[] } {
  const forms = [options.useFactory, options.useClass, options.useExisting].filter(Boolean);

  if (forms.length !== 1)
    throw new TypeError(`${where}: give exactly one of useFactory, useClass or useExisting`);

  if (options.useFactory)
    return {
      factory: options.useFactory as OptionsFactory,
      inject: options.inject ?? [],
      extra: [],
    };

  const name = options.name ?? DEFAULT_DATA_SOURCE;
  const create = (f: TypeOrmOptionsFactory) => f.createTypeOrmOptions(name);

  if (options.useClass)
    return {
      factory: create as OptionsFactory,
      inject: [options.useClass],
      extra: [options.useClass],
    };

  return { factory: create as OptionsFactory, inject: [options.useExisting!], extra: [] };
}
