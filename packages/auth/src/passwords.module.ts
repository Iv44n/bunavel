import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import type { PasswordsOptions } from './interfaces/passwords-options.interface';
import { Passwords } from './passwords.service';

/**
 * Provides Passwords everywhere (global), configured once:
 *
 *   imports: [PasswordsModule.forRoot({ algorithm: 'bcrypt', cost: 12 })]
 */
@Module({})
export class PasswordsModule {
  static forRoot(options: PasswordsOptions = {}): DynamicModule {
    return {
      module: PasswordsModule,
      global: true,
      providers: [{ provide: Passwords, useValue: new Passwords(options) }],
      exports: [Passwords],
    };
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => PasswordsOptions | Promise<PasswordsOptions>;
  }): DynamicModule {
    return {
      module: PasswordsModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: Passwords,
          useFactory: async (...deps: never[]) => new Passwords(await options.useFactory(...deps)),
          inject: options.inject ?? [],
        },
      ],
      exports: [Passwords],
    };
  }
}
