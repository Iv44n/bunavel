import type { Class, ModuleImport, Token } from '@bunavel/core';
import type { PrismaModuleOptions } from './prisma-module-options.interface';
import type { PrismaOptionsFactory } from './prisma-options-factory.interface';

/** What forRootAsync's factory returns: everything but the name, which is fixed up front. */
export type PrismaFactoryOptions = Omit<PrismaModuleOptions, 'name'>;

/** `PrismaModule.forRootAsync()`: options from DI. Give one of the `use*` keys. */
export interface PrismaModuleAsyncOptions {
  name?: string;
  /**
   * The `@bunavel/sql` connection to run on (see `PrismaModuleOptions.sql`). Given here, not
   * by the factory, because it is injected before the factory runs.
   */
  sql?: true | string;
  /** Modules whose exports the factory needs. */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory?: (...deps: never[]) => PrismaFactoryOptions | Promise<PrismaFactoryOptions>;
  /** A class whose `createPrismaOptions()` gives the options (built for this module). */
  useClass?: Class<PrismaOptionsFactory>;
  /** An existing provider implementing `createPrismaOptions()`. */
  useExisting?: Token<PrismaOptionsFactory>;
}
