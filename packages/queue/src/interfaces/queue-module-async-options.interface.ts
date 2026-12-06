import type { ModuleImport, Token } from '@bunavel/core';
import type { QueueModuleOptions } from './queue-module-options.interface';

export interface QueueModuleAsyncOptions {
  /** Fixed here, not in the factory: tokens are built before it runs. */
  configKey?: string;
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (
    ...deps: never[]
  ) => Omit<QueueModuleOptions, 'configKey'> | Promise<Omit<QueueModuleOptions, 'configKey'>>;
}
