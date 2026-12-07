import type { Class, ModuleImport, Token } from '@bunavel/core';
import type { DrizzleModuleOptions } from './drizzle-module-options.interface';
import type { DrizzleOptionsFactory } from './drizzle-options-factory.interface';

/** What forRootAsync's factory returns: everything but the name, which is fixed up front. */
export type DrizzleFactoryOptions = Omit<DrizzleModuleOptions, 'name'>;

/** What forRootAsync's factory returns (another name for DrizzleFactoryOptions). */
export type DrizzleModuleFactoryOptions = DrizzleFactoryOptions;

/** `DrizzleModule.forRootAsync()`: options from DI. Give one of the `use*` keys. */
export interface DrizzleModuleAsyncOptions {
  name?: string;
  /**
   * The `@bunavel/sql` connection to share (see `DrizzleModuleOptions.sql`). Given here, not
   * by the factory, because it is injected before the factory runs.
   */
  sql?: true | string;
  /** Modules whose exports the factory needs. */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory?: (...deps: never[]) => DrizzleFactoryOptions | Promise<DrizzleFactoryOptions>;
  /** A class whose `createDrizzleOptions()` gives the options (built for this module). */
  useClass?: Class<DrizzleOptionsFactory>;
  /** An existing provider implementing `createDrizzleOptions()`. */
  useExisting?: Token<DrizzleOptionsFactory>;
}
