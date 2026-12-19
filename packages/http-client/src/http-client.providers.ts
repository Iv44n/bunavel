import type { Provider, Token } from '@bunavel/core';
import { HttpClient } from './http-client';
import { HTTP_CLIENT_OPTIONS } from './http-client.constants';
import { HttpClients } from './http-clients';
import type { HttpClientModuleOptions } from './interfaces/http-client-module-options.interface';

/** What HttpClientModule exports: the clients by name, the default client and the options. */
export const httpClientExports: Token[] = [HttpClients, HttpClient, HTTP_CLIENT_OPTIONS];

/** The providers built from the options provider: the clients, then the default one. */
export function httpClientProviders(options: Provider): Provider[] {
  return [
    options,
    {
      provide: HttpClients,
      inject: [HTTP_CLIENT_OPTIONS],
      useFactory: (o: HttpClientModuleOptions) => new HttpClients(o),
    },
    {
      provide: HttpClient,
      inject: [HttpClients],
      useFactory: (clients: HttpClients) => clients.get(),
    },
  ];
}
