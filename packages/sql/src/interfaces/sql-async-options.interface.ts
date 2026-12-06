import type { ModuleImport, Token } from '@bunavel/core';
import type { SqlOptions } from './sql-options.interface';

export interface SqlAsyncOptions {
  name?: string;
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => SqlOptions | Promise<SqlOptions>;
}
