import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { inject } from '@bunavel/core';
import { Mount, type Mountable, type RequestContext, type User } from '@bunavel/http';
import { Authenticator } from './authenticator';
import { Gate } from './gate';
import { AuthGuard } from './guards';
import { AUTH_OPTIONS } from './tokens';

type Awaitable<T> = T | Promise<T>;

export interface AuthModuleOptions {
  /** Resolve the request's user, or null/undefined for anonymous requests. */
  authenticate(ctx: RequestContext): Awaitable<User | null | undefined>;
  /**
   * The user's roles, for @Roles(). Default: `user.roles` (an array), or `user.role` split
   * on commas (Better Auth's admin plugin stores several roles as 'admin,user').
   */
  roles?(user: User): readonly string[] | null | undefined;
  /** Serve an auth server (e.g. Better Auth) under a path prefix. */
  mount?: { path: string; fetch(req: Request): Response | Promise<Response> };
}

export { AUTH_OPTIONS };

/** Mounts `options.mount` (if any) via the app's mount mechanism. */
@Mount()
class AuthMount implements Mountable {
  private readonly options = inject(AUTH_OPTIONS);
  get path(): string | null {
    return this.options.mount?.path ?? null;
  }
  fetch(req: Request) {
    return this.options.mount!.fetch(req);
  }
}

const providers = [
  {
    provide: Authenticator,
    useFactory: (o: AuthModuleOptions) => ({
      authenticate: (ctx: RequestContext) => o.authenticate(ctx),
    }),
    inject: [AUTH_OPTIONS],
  },
  Gate,
  AuthGuard,
  AuthMount,
];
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
