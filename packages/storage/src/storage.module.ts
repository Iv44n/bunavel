import { Module, type DynamicModule } from '@bunavel/core';
import type { StorageAsyncOptions } from './interfaces/storage-async-options.interface';
import type { StorageOptions } from './interfaces/storage-options.interface';
import { providers } from './storage.providers';
import { Storage } from './storage.service';

@Module({})
export class StorageModule {
  static forRoot(options: StorageOptions = {}): DynamicModule {
    const { global = true, ...storageOptions } = options;

    return {
      module: StorageModule,
      global,
      providers: [
        { provide: Storage, useFactory: () => new Storage(storageOptions) },
        ...providers,
      ],
      exports: [Storage],
    };
  }

  static forRootAsync(options: StorageAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => StorageOptions | Promise<StorageOptions>;

    return {
      module: StorageModule,
      global: options.global ?? true,
      imports: options.imports,
      providers: [
        {
          provide: Storage,
          inject: options.inject,
          useFactory: async (...deps: unknown[]) => {
            const { global: _global, ...storageOptions } = await factory(...deps);

            return new Storage(storageOptions);
          },
        },
        ...providers,
      ],
      exports: [Storage],
    };
  }
}
