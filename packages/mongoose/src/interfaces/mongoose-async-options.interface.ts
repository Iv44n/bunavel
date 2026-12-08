import type { Class, ModuleImport, Token } from '@bunavel/core';
import type { MongooseFactoryOptions } from './mongoose-module-options.interface';

/** For `forRootAsync({ useClass })` and `{ useExisting }`. */
export interface MongooseOptionsFactory {
  /** `name` is the connection's (`'default'` when none is given). */
  createMongooseOptions(name?: string): MongooseFactoryOptions | Promise<MongooseFactoryOptions>;
}

/** `MongooseModule.forRootAsync()`: the URI and options from DI. Give one of the `use*` keys. */
export interface MongooseModuleAsyncOptions {
  connectionName?: string;
  /** Modules whose exports the factory needs. */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory?: (...deps: never[]) => MongooseFactoryOptions | Promise<MongooseFactoryOptions>;
  /** A class whose `createMongooseOptions()` gives the options (built for this module). */
  useClass?: Class<MongooseOptionsFactory>;
  /** An existing provider implementing `createMongooseOptions()`. */
  useExisting?: Token<MongooseOptionsFactory>;
}
