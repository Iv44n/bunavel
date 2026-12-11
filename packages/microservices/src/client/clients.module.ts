import {
  inject,
  InjectionToken,
  Module,
  ModuleRef,
  type DynamicModule,
  type Provider,
  type Token,
} from '@bunavel/core';
import type {
  ClientOptions,
  ClientProviderOptions,
  ClientsModuleAsyncEntry,
} from '../interfaces/client-options.interface';
import { ClientProxy } from './client-proxy';
import { createClient } from './create-client';
import { WireOptionsError } from '../wire/wire-options.error';

const tokens = new Map<string, InjectionToken<ClientProxy>>();

/** The token of a client registered under a string name. */
export function clientToken(name: string | InjectionToken<ClientProxy>): Token<ClientProxy> {
  if (typeof name !== 'string') return name;

  let token = tokens.get(name);

  if (!token) tokens.set(name, (token = new InjectionToken<ClientProxy>(`ClientProxy(${name})`)));

  return token;
}

/**
 * Returns the client registered under `name`. Call it in a field initializer or constructor,
 * like `inject()`.
 *
 *   private readonly math = injectClient('MATH_SERVICE');
 *   private readonly heroes = injectClient<ClientGrpc>('HERO_PACKAGE').getService<Heroes>('HeroService');
 */
export function injectClient<T extends ClientProxy = ClientProxy>(
  name: string | InjectionToken<ClientProxy>,
): T {
  return inject(clientToken(name)) as T;
}

/** Gives client factories the app's providers (a RedisModule connection to reuse). */
class ClientsResolver {
  private readonly moduleRef = inject(ModuleRef);
  readonly resolve = <T>(token: Token<T>): T | undefined =>
    this.moduleRef.get(token, { optional: true });
}

export interface ClientsModuleOptions {
  /** Make the clients injectable everywhere. Default false. */
  isGlobal?: boolean;
}

@Module({})
export class ClientsModule {
  /** Token of a client registered under a string name: `inject(ClientsModule.token('MATH'))`. */
  static token(name: string): Token<ClientProxy> {
    return clientToken(name);
  }

  /**
   * One ClientProxy per entry, injected by name (`injectClient(name)`). Each connects on
   * first use and closes on app shutdown.
   *
   *   ClientsModule.register([{ name: 'MATH_SERVICE', transport: Transport.TCP, options: { port: 3001 } }])
   */
  static register(
    clients: readonly ClientProviderOptions[],
    options: ClientsModuleOptions = {},
  ): DynamicModule {
    return ClientsModule.build(
      clients.map(({ name, ...rest }) => ({
        name,
        inject: [],
        useFactory: () => rest as ClientOptions,
      })),
      options,
    );
  }

  /** Like register(), with each client's options from a factory (ConfigService, ...). */
  static registerAsync(
    clients: readonly ClientsModuleAsyncEntry[],
    options: ClientsModuleOptions = {},
  ): DynamicModule {
    return ClientsModule.build(clients, options);
  }

  private static build(
    clients: readonly ClientsModuleAsyncEntry[],
    options: ClientsModuleOptions,
  ): DynamicModule {
    const seen = new Set<Token>();
    const providers: Provider[] = [ClientsResolver];
    const imports = clients.flatMap((c) => c.imports ?? []);

    for (const entry of clients) {
      const token = clientToken(entry.name);

      if (seen.has(token))
        throw new Error(`ClientsModule: client "${String(entry.name)}" registered twice`);

      seen.add(token);
      const factory = entry.useFactory as (
        ...deps: unknown[]
      ) => ClientOptions | Promise<ClientOptions>;

      providers.push({
        provide: token,
        inject: [ClientsResolver, ...(entry.inject ?? [])],
        useFactory: async (resolver: ClientsResolver, ...deps: unknown[]) => {
          const clientOptions = await factory(...deps);

          try {
            return createClient(clientOptions, resolver.resolve);
          } catch (error) {
            // Name the client whose wire options were refused; other errors pass as they are.
            if (!(error instanceof WireOptionsError)) throw error;

            throw new WireOptionsError(
              `ClientsModule: client "${String(entry.name)}": ${error.message}`,
              { cause: error },
            );
          }
        },
      } as Provider);
    }

    return {
      module: ClientsModule,
      global: options.isGlobal === true,
      imports,
      providers,
      exports: [...seen],
    };
  }
}
