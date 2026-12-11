import { Module, type DynamicModule, type Provider, type Token } from '@bunavel/core';
import type {
  PrismaFactoryOptions,
  PrismaModuleAsyncOptions,
} from './interfaces/prisma-async-options.interface';
import type { PrismaModuleOptions } from './interfaces/prisma-module-options.interface';
import type { PrismaOptionsFactory } from './interfaces/prisma-options-factory.interface';
import { DEFAULT_CONNECTION, getOptionsToken } from './prisma.constants';
import { prismaExports, prismaProviders } from './prisma.providers';
import { validateOptions } from './utils/validate-options';

/**
 * Prisma 7 clients as providers:
 *
 *   PrismaModule.forRoot({ client: PrismaClient, sql: 'default' }), // Bun.sql, SqlModule's pool
 *   PrismaModule.forRoot({ client: PrismaClient, connection: process.env.DATABASE_URL }),
 *   PrismaModule.forRoot({ client: PrismaClient, options: { adapter: new PrismaPg(url) } }),
 *   PrismaModule.forRoot({ name: 'audit', client: new AuditClient({ adapter }) }),
 *
 * Global: `inject(getPrismaToken<PrismaClient>())` or `@InjectPrisma()` anywhere, plus a
 * `PrismaTransactionHost` per client for `@Transactional()`.
 */
@Module({})
export class PrismaModule {
  static forRoot(options: PrismaModuleOptions): DynamicModule {
    const where = `PrismaModule.forRoot(${options?.name ?? DEFAULT_CONNECTION})`;
    // Validated now, so a bad option fails where forRoot() is called.
    const { name, ...rest } = validateOptions(options, where);

    return PrismaModule.build(name, { provide: getOptionsToken(name), useValue: rest }, rest.sql);
  }

  static forRootAsync(options: PrismaModuleAsyncOptions): DynamicModule {
    const { name, sql, imports } = options;
    const where = `PrismaModule.forRootAsync(${name ?? DEFAULT_CONNECTION})`;
    const { factory, inject, extra } = asyncFactory(options, where);

    const resolve = async (...deps: unknown[]) => {
      const resolved = await factory(...deps);

      if (sql !== undefined && resolved?.sql !== undefined && resolved.sql !== sql)
        throw new TypeError(`${where}: give sql once, to forRootAsync() or by the factory`);

      return validateOptions(sql === undefined ? resolved : { ...resolved, sql }, where);
    };

    const module = PrismaModule.build(
      name,
      { provide: getOptionsToken(name), useFactory: resolve, inject },
      sql,
    );

    return { ...module, providers: [...extra, ...(module.providers ?? [])], imports };
  }

  private static build(
    name: string | undefined,
    options: Provider,
    sql: true | string | undefined,
  ): DynamicModule {
    return {
      module: PrismaModule,
      global: true,
      providers: prismaProviders(name, options, sql),
      exports: prismaExports(name),
    };
  }
}

type OptionsFactory = (...deps: unknown[]) => PrismaFactoryOptions | Promise<PrismaFactoryOptions>;

/** The three forRootAsync forms, as one factory plus the providers it needs. */
function asyncFactory(
  options: PrismaModuleAsyncOptions,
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
  const create = (f: PrismaOptionsFactory) => f.createPrismaOptions(name);

  if (options.useClass)
    return {
      factory: create as OptionsFactory,
      inject: [options.useClass],
      extra: [options.useClass],
    };

  return { factory: create as OptionsFactory, inject: [options.useExisting!], extra: [] };
}
