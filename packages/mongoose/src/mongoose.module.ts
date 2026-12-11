import { Module, type DynamicModule, type Provider, type Token } from '@bunavel/core';
import type { ModelDefinition } from './interfaces/model-definition.interface';
import type {
  MongooseModuleAsyncOptions,
  MongooseOptionsFactory,
} from './interfaces/mongoose-async-options.interface';
import type {
  MongooseFactoryOptions,
  MongooseModuleOptions,
} from './interfaces/mongoose-module-options.interface';
import { DEFAULT_CONNECTION, getOptionsToken } from './mongoose.constants';
import { featureProviders, featureTokens, rootExports, rootProviders } from './mongoose.providers';
import { validateOptions } from './utils/validate-options';

/**
 * Mongoose connections and models as providers:
 *
 *   MongooseModule.forRoot(process.env.MONGO_URL),
 *   MongooseModule.forRoot(process.env.LOGS_URL, { connectionName: 'logs' }),
 *   MongooseModule.forFeature([{ name: Cat.name, schema: CatSchema }]), // @InjectModel(Cat.name)
 *
 * The connections are global; a `forFeature()` module exports its models to the module that
 * imports it.
 */
@Module({})
export class MongooseModule {
  static forRoot(uri: string, options: MongooseModuleOptions = {}): DynamicModule {
    const { connectionName: name, ...rest } = options;
    const where = `MongooseModule.forRoot(${name ?? DEFAULT_CONNECTION})`;
    const resolved = validateOptions({ ...rest, uri }, where);

    return MongooseModule.root(name, { provide: getOptionsToken(name), useValue: resolved });
  }

  static forRootAsync(options: MongooseModuleAsyncOptions): DynamicModule {
    const { connectionName: name, imports } = options;
    const where = `MongooseModule.forRootAsync(${name ?? DEFAULT_CONNECTION})`;
    const { factory, inject, extra } = asyncFactory(options, where);
    const resolve = async (...deps: unknown[]) => validateOptions(await factory(...deps), where);
    const module = MongooseModule.root(name, {
      provide: getOptionsToken(name),
      useFactory: resolve,
      inject,
    });

    return { ...module, providers: [...extra, ...(module.providers ?? [])], imports };
  }

  /**
   * Models on a connection (`'default'`, or the one named), injected with
   * `@InjectModel(name)` or `inject(getModelToken(name))`; each discriminator too, by its name.
   */
  static forFeature(models: ModelDefinition[], connectionName?: string): DynamicModule {
    return {
      module: MongooseModule,
      providers: featureProviders(models, connectionName),
      exports: featureTokens(models, connectionName),
    };
  }

  private static root(name: string | undefined, options: Provider): DynamicModule {
    return {
      module: MongooseModule,
      global: true,
      providers: rootProviders(name, options),
      exports: rootExports(name),
    };
  }
}

type OptionsFactory = (
  ...deps: unknown[]
) => MongooseFactoryOptions | Promise<MongooseFactoryOptions>;

/** The three forRootAsync forms, as one factory plus the providers it needs. */
function asyncFactory(
  options: MongooseModuleAsyncOptions,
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

  const name = options.connectionName ?? DEFAULT_CONNECTION;
  const create = (f: MongooseOptionsFactory) => f.createMongooseOptions(name);

  if (options.useClass)
    return {
      factory: create as OptionsFactory,
      inject: [options.useClass],
      extra: [options.useClass],
    };

  return { factory: create as OptionsFactory, inject: [options.useExisting!], extra: [] };
}
