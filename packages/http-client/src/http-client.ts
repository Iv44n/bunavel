import type { StandardSchemaV1 } from '@bunavel/core';
import { instrumentationHere, type Instrumentation } from '@bunavel/core/internal';
import { execute } from './execute';
import { DEFAULT_CLIENT } from './http-client.constants';
import type { DataOf, HttpMethod } from './http-client.types';
import type { HttpClientOptions } from './interfaces/http-client-options.interface';
import type { HttpRequestOptions } from './interfaces/http-request-options.interface';
import type { HttpResponse } from './interfaces/http-response.interface';
import type { ResolvedClientOptions } from './interfaces/resolved-client-options.interface';
import { mergeClientOptions } from './utils/merge-client-options';
import { prepareRequest } from './utils/prepare-request';
import { resolveClientOptions } from './utils/resolve-client-options';

type Url = string | URL;
type Schema = StandardSchemaV1 | undefined;
type Reply<T, S> = Promise<HttpResponse<DataOf<T, S>>>;

/**
 * Outbound HTTP on fetch: a base URL, default headers and query, a timeout per attempt,
 * retries, interceptors, and errors that say what failed. `data` is the body read as JSON
 * (or text), typed by the type argument or by a schema's output:
 *
 *   const { data } = await http.get<User>(`/users/${id}`);
 *   const { data } = await http.post('/charges', { json: { amount }, schema: Charge });
 *
 * Inject the default client with `inject(HttpClient)`, a named one with
 * `@InjectHttpClient('stripe')`, or make one with `new HttpClient({ baseUrl })`.
 */
export class HttpClient {
  readonly name: string;
  private readonly config: ResolvedClientOptions;
  private readonly instrumentation: () => Instrumentation | undefined;

  constructor(
    private readonly options: HttpClientOptions = {},
    name: string = DEFAULT_CLIENT,
  ) {
    this.name = name;
    this.config = resolveClientOptions(options, name);
    // The app this client is built in (by DI), else the app of the call it runs in.
    this.instrumentation = instrumentationHere();
  }

  get<T = unknown, S extends Schema = undefined>(
    url: Url,
    options?: HttpRequestOptions<S>,
  ): Reply<T, S> {
    return this.request<T, S>('GET', url, options);
  }

  head(url: Url, options?: HttpRequestOptions): Reply<undefined, undefined> {
    return this.request<undefined>('HEAD', url, options);
  }

  post<T = unknown, S extends Schema = undefined>(
    url: Url,
    options?: HttpRequestOptions<S>,
  ): Reply<T, S> {
    return this.request<T, S>('POST', url, options);
  }

  put<T = unknown, S extends Schema = undefined>(
    url: Url,
    options?: HttpRequestOptions<S>,
  ): Reply<T, S> {
    return this.request<T, S>('PUT', url, options);
  }

  patch<T = unknown, S extends Schema = undefined>(
    url: Url,
    options?: HttpRequestOptions<S>,
  ): Reply<T, S> {
    return this.request<T, S>('PATCH', url, options);
  }

  delete<T = unknown, S extends Schema = undefined>(
    url: Url,
    options?: HttpRequestOptions<S>,
  ): Reply<T, S> {
    return this.request<T, S>('DELETE', url, options);
  }

  /** Any method: `http.request('OPTIONS', '/files')`. */
  async request<T = unknown, S extends Schema = undefined>(
    method: HttpMethod,
    url: Url,
    options: HttpRequestOptions<S> = {},
  ): Reply<T, S> {
    const req = prepareRequest(this.config, method, url, options);
    const response = await execute(req, this.instrumentation());

    // data is the schema's output when one was given, else the body as the caller typed it.
    return response as HttpResponse<DataOf<T, S>>;
  }

  /**
   * A client with these options over this one's (headers and query merged, interceptors
   * added after this one's): a per-tenant token, a sub-path.
   *
   *   const tenant = http.extend({ headers: { authorization: `Bearer ${token}` } });
   */
  extend(options: HttpClientOptions): HttpClient {
    return new HttpClient(mergeClientOptions(this.options, options), this.name);
  }
}
