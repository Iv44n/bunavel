import type { ModuleImport, Token } from '@bunavel/core';
import type { StorageOptions } from './storage-options.interface';

export interface StorageAsyncOptions {
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (
    ...deps: never[]
  ) => Omit<StorageOptions, 'global'> | Promise<Omit<StorageOptions, 'global'>>;
  /** Default true. */
  global?: boolean;
}
