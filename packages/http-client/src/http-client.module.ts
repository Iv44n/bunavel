import { Module, type DynamicModule } from '@bunavel/core';
import { HTTP_CLIENT_OPTIONS } from './http-client.constants';
import { httpClientExports, httpClientProviders } from './http-client.providers';
import { HttpClients } from './http-clients';
import type {
  HttpClientModuleAsyncOptions,
  HttpClientModuleOptions,
} from './interfaces/http-client-module-options.interface';

/**
 * Outbound HTTP clients: a default one and named ones.
 *
 *   HttpClientModule.forRoot({
 *     timeout: '10s',
 *     clients: {
 *       stripe: { baseUrl: 'https://api.stripe.com/v1', retry: 3, headers: { authorization } },
 *     },
 *   })
 *
 * Global: `inject(HttpClient)` is the default client, `@InjectHttpClient('stripe')` (or
 * `inject(HttpClients).get('stripe')`) a named one.
 */
@Module({})
export class HttpClientModule {
  static forRoot(options: HttpClientModuleOptions = {}): DynamicModule {
    // Checked now, so a bad option fails where forRoot() is called. DI builds the clients
    // again in the app, so they report to that app's tracer.
    void new HttpClients(options);

    return {
      module: HttpClientModule,
      global: true,
      providers: httpClientProviders({ provide: HTTP_CLIENT_OPTIONS, useValue: options }),
      exports: httpClientExports,
    };
  }

  /**
   * Options from other providers:
   *
   *   HttpClientModule.forRootAsync({
   *     inject: [ConfigService],
   *     useFactory: (config: ConfigService) => ({
   *       clients: { stripe: { baseUrl: config.get('STRIPE_URL'), headers: { authorization: config.get('STRIPE_KEY') } } },
   *     }),
   *   })
   */
  static forRootAsync(options: HttpClientModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => HttpClientModuleOptions | Promise<HttpClientModuleOptions>;

    return {
      module: HttpClientModule,
      global: true,
      imports: options.imports ?? [],
      providers: httpClientProviders({
        provide: HTTP_CLIENT_OPTIONS,
        inject: options.inject ?? [],
        useFactory: (...deps: unknown[]) => factory(...deps),
      }),
      exports: httpClientExports,
    };
  }
}
