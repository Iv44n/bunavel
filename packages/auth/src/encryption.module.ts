import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { Encryption } from './encryption.service';
import type { EncryptionOptions } from './interfaces/encryption-options.interface';

/**
 * Provides Encryption everywhere (global), configured once; keys are checked at boot. The
 * options (raw keys) aren't registered as a provider of their own, so nothing can look them up.
 *
 *   imports: [EncryptionModule.forRoot({ keys: [{ id: '2025', key: process.env.APP_KEY! }] })]
 *   imports: [EncryptionModule.forRoot({ keys: keysFromEnv(process.env.APP_KEYS, 'APP_KEYS') })]
 */
@Module({})
export class EncryptionModule {
  static forRoot(options: EncryptionOptions): DynamicModule {
    return {
      module: EncryptionModule,
      global: true,
      providers: [{ provide: Encryption, useValue: new Encryption(options) }],
      exports: [Encryption],
    };
  }

  /** Options from other providers, e.g. ConfigService: `inject: [ConfigService]`. */
  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => EncryptionOptions | Promise<EncryptionOptions>;
  }): DynamicModule {
    return {
      module: EncryptionModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: Encryption,
          useFactory: async (...deps: never[]) => new Encryption(await options.useFactory(...deps)),
          inject: options.inject ?? [],
        },
      ],
      exports: [Encryption],
    };
  }
}
