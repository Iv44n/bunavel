import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import type { Awaitable } from './auth.types';
import type { JwtOptions } from './interfaces/jwt-options.interface';
import { jwtProviders } from './jwt.providers';
import { JwtService } from './jwt.service';

/**
 * Provides JwtService everywhere (global), configured once; keys are imported and checked at
 * boot. With `jwksPath`, the public keys are served there as a JSON Web Key Set.
 *
 *   imports: [JwtModule.forRoot({ keys: [{ kid: '2025-01', alg: 'EdDSA', key: privatePem }] })]
 *
 * To authenticate requests with it, pair it with AuthModule and jwtAuthenticator().
 */
@Module({})
export class JwtModule {
  static forRoot(options: JwtOptions): DynamicModule {
    return {
      module: JwtModule,
      global: true,
      providers: jwtProviders(() => options),
      exports: [JwtService],
    };
  }

  /** Options from other providers, e.g. ConfigService: `inject: [ConfigService]`. */
  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => Awaitable<JwtOptions>;
  }): DynamicModule {
    return {
      module: JwtModule,
      global: true,
      imports: options.imports ?? [],
      providers: jwtProviders(options.useFactory, options.inject),
      exports: [JwtService],
    };
  }
}
