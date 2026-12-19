import type { ModuleImport, Token } from '@bunavel/core';
import type { Awaitable } from '../http-client.types';
import type { HttpClientOptions } from './http-client-options.interface';

/**
 * The default client's options, plus named clients. Named clients start from the default
 * client's options: their headers and query are merged over it, their interceptors run after
 * its ones, and any other option they set replaces it.
 */
export interface HttpClientModuleOptions extends HttpClientOptions {
  /** Named clients, injected with `@InjectHttpClient('stripe')`. */
  clients?: Record<string, HttpClientOptions>;
}

export interface HttpClientModuleAsyncOptions {
  /** Modules whose exports the factory needs. */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => Awaitable<HttpClientModuleOptions>;
}
