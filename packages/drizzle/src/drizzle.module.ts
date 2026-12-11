import { Module, type DynamicModule, type Provider, type Token } from '@bunavel/core';
import { DEFAULT_CONNECTION, getOptionsToken } from './drizzle.constants';
import { drizzleExports, drizzleProviders } from './drizzle.providers';
import type {
  DrizzleFactoryOptions,
  DrizzleModuleAsyncOptions,
} from './interfaces/drizzle-async-options.interface';
import type { DrizzleModuleOptions } from './interfaces/drizzle-module-options.interface';
import type { DrizzleOptionsFactory } from './interfaces/drizzle-options-factory.interface';
import { validateOptions } from './utils/validate-options';

/**
 * Drizzle ORM on Bun's drivers:
 *
 *   DrizzleModule.forRoot({ connection: process.env.DATABASE_URL, schema }),
 *   DrizzleModule.forRoot({ sql: 'default', schema }), // share SqlModule's pool
 *   DrizzleModule.forRoot({ name: 'cache', drizzle, client: new Database('cache.db') }),
 *
 * Global: `inject(getDrizzleToken<Db>())` or `@InjectDrizzle()` anywhere, plus a
 * `DrizzleTransactionHost` per database for `@Transactional()`.
 */
@Module({})
export class DrizzleModule {
  static forRoot(options: DrizzleModuleOptions): DynamicModule {
    const where = `DrizzleModule.forRoot(${options?.name ?? DEFAULT_CONNECTION})`;
    // Validated now, so a bad option fails where forRoot() is called.
    const { name, ...rest } = validateOptions(options, where);

    return DrizzleModule.build(name, { provide: getOptionsToken(name), useValue: rest }, rest.sql);
  }

  static forRootAsync(options: DrizzleModuleAsyncOptions): DynamicModule {
    const { name, sql, imports } = options;
    const where = `DrizzleModule.forRootAsync(${name ?? DEFAULT_CONNECTION})`;
    const { factory, inject, extra } = asyncFactory(options, where);

    const resolve = async (...deps: unknown[]) => {
      const resolved = await factory(...deps);

      if (sql !== undefined && resolved?.sql !== undefined && resolved.sql !== sql)
        throw new TypeError(`${where}: give sql once, to forRootAsync() or by the factory`);

      return validateOptions(sql === undefined ? resolved : { ...resolved, sql }, where);
    };

    const module = DrizzleModule.build(
      name,
      { provide: getOptionsToken(name), useFactory: resolve, inject },
      sql,
    );

    return {
      ...module,
      providers: [...extra, ...(module.providers ?? [])],
      imports,
    };
  }

  private static build(
    name: string | undefined,
    options: Provider,
    sql: true | string | undefined,
  ): DynamicModule {
    return {
      module: DrizzleModule,
      global: true,
      providers: drizzleProviders(name, options, sql),
      exports: drizzleExports(name),
    };
  }
}

type OptionsFactory = (
  ...deps: unknown[]
) => DrizzleFactoryOptions | Promise<DrizzleFactoryOptions>;

/**
 * The three forRootAsync forms (useFactory, useClass, useExisting), as one factory plus the
 * providers it needs.
 */
function asyncFactory(
  options: DrizzleModuleAsyncOptions,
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

  const name = options.name ?? DEFAULT_CONNECTION;
  const create = (f: DrizzleOptionsFactory) => f.createDrizzleOptions(name);

  if (options.useClass)
    return {
      factory: create as OptionsFactory,
      inject: [options.useClass],
      extra: [options.useClass],
    };

  return { factory: create as OptionsFactory, inject: [options.useExisting!], extra: [] };
}
