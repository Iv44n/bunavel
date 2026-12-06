import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { AUTH_OPTIONS } from './auth.constants';
import { providers } from './auth.providers';
import type { Awaitable } from './auth.types';
import { Authenticator } from './authenticator';
import { Gate } from './gate.service';
import { AuthGuard } from './guards/auth.guard';
import type { AuthModuleOptions } from './interfaces/auth-module-options.interface';

const exports = [Authenticator, Gate, AuthGuard, AUTH_OPTIONS];

/**
 * Global auth wiring: Authenticator, AuthGuard and Gate become injectable
 * everywhere. Enable the guard app-wide with `app.useGlobalGuards(AuthGuard)`.
 */
@Module({})
export class AuthModule {
  static forRoot(options: AuthModuleOptions): DynamicModule {
    return {
      module: AuthModule,
      global: true,
      providers: [{ provide: AUTH_OPTIONS, useValue: options }, ...providers],
      exports,
    };
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => Awaitable<AuthModuleOptions>;
  }): DynamicModule {
    return {
      module: AuthModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        { provide: AUTH_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
        ...providers,
      ],
      exports,
    };
  }
}
