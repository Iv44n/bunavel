import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { BETTER_AUTH } from './auth.constants';
import { AuthModule } from './auth.module';
import { betterAuth } from './better-auth.adapter';
import { BetterAuthPermissions } from './better-auth-permissions.service';
import type { BetterAuthLike } from './interfaces/better-auth-like.interface';

@Module({})
class BetterAuthInstanceModule {}

/**
 * Better Auth wired into bunavel: mounts its handler, resolves ctx.user from
 * its session (AuthModule is configured for you), and provides
 * BetterAuthPermissions plus the instance itself (BETTER_AUTH). Global.
 *
 *   imports: [BetterAuthModule.forRoot({ auth })]
 */
@Module({})
export class BetterAuthModule {
  static forRoot(options: { auth: BetterAuthLike }): DynamicModule {
    return BetterAuthModule.build({
      module: BetterAuthInstanceModule,
      providers: [{ provide: BETTER_AUTH, useValue: options.auth }],
      exports: [BETTER_AUTH],
    });
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => BetterAuthLike | Promise<BetterAuthLike>;
  }): DynamicModule {
    return BetterAuthModule.build({
      module: BetterAuthInstanceModule,
      imports: options.imports ?? [],
      providers: [
        { provide: BETTER_AUTH, useFactory: options.useFactory, inject: options.inject ?? [] },
      ],
      exports: [BETTER_AUTH],
    });
  }

  private static build(instance: DynamicModule): DynamicModule {
    return {
      module: BetterAuthModule,
      global: true,
      imports: [
        instance,
        AuthModule.forRootAsync({
          imports: [instance],
          inject: [BETTER_AUTH],
          useFactory: (auth: BetterAuthLike) => betterAuth(auth),
        }),
      ],
      providers: [BetterAuthPermissions],
      exports: [BETTER_AUTH, BetterAuthPermissions],
    };
  }
}
