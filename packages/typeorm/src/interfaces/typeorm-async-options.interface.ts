import type { Class, ModuleImport, Token } from '@bunavel/core';
import type { DataSource, DataSourceOptions } from 'typeorm';
import type { TypeOrmModuleOptions } from './typeorm-module-options.interface';

/** What forRootAsync's factory returns: everything but the name, which is fixed up front. */
export type TypeOrmFactoryOptions = Omit<TypeOrmModuleOptions, 'name'>;

/** For `forRootAsync({ useClass })` and `{ useExisting }`. */
export interface TypeOrmOptionsFactory {
  /** `name` is the data source's (`'default'` when none is given). */
  createTypeOrmOptions(name?: string): TypeOrmFactoryOptions | Promise<TypeOrmFactoryOptions>;
}

/** `TypeOrmModule.forRootAsync()`: options from DI. Give one of the `use*` keys. */
export interface TypeOrmModuleAsyncOptions {
  name?: string;
  /** Modules whose exports the factory needs. */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory?: (...deps: never[]) => TypeOrmFactoryOptions | Promise<TypeOrmFactoryOptions>;
  /** A class whose `createTypeOrmOptions()` gives the options (built for this module). */
  useClass?: Class<TypeOrmOptionsFactory>;
  /** An existing provider implementing `createTypeOrmOptions()`. */
  useExisting?: Token<TypeOrmOptionsFactory>;
  /**
   * Builds the data source from the resolved options (a subclass, an extension...). It is
   * initialized and destroyed by the module as usual. Default `new DataSource(options)`.
   */
  dataSourceFactory?: (options: DataSourceOptions) => DataSource | Promise<DataSource>;
}
