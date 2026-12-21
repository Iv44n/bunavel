import type { Client, ClientMethod, HeadersInput, HeadersRecord, RouteMap } from './client.types';
import { ClientError } from './client-error';
import type { ClientOptions, ErrorBody, SafeResult } from './interfaces';
import { buildUrl } from './utils/build-url';
import { encodeBody } from './utils/encode-body';
import { fillPath } from './utils/fill-path';
import { toHeaders } from './utils/merge-headers';
import { readBody } from './utils/read-body';
import { resolveBaseUrl } from './utils/resolve-base-url';

interface CallOptions {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: HeadersInput | HeadersRecord;
  signal?: AbortSignal;
}

type Untyped = (path: string, options?: CallOptions) => Promise<unknown>;

/**
 * A typed client for an app's routes. `R` is the map `bunavel routes` writes; the base URL
 * includes any global prefix ('https://api.example.com/api'). In a browser it may be relative
 * ('/api'): it resolves against the page's origin.
 *
 *   const api = createClient<ApiRoutes>('http://localhost:3000');
 *   const user = await api.get('/users/:id', { params: { id: 1 } });
 *
 * Resolves with the parsed body of a 2xx answer and rejects with ClientError otherwise; the
 * `api.safe` calls resolve with a SafeResult instead. Network failures reject either way.
 */
export function createClient<R extends RouteMap>(
  baseUrl: string | URL,
  options: ClientOptions = {},
): Client<R> {
  const base = resolveBaseUrl(baseUrl);
  const send = options.fetch ?? ((req: Request) => fetch(req));

  async function request(
    method: ClientMethod,
    path: string,
    opts: CallOptions = {},
  ): Promise<SafeResult<unknown>> {
    const url = buildUrl(base, fillPath(path, opts.params), opts.query);
    const headers = toHeaders(options.headers);
    const own = toHeaders(opts.headers);

    own.forEach((value, key) => headers.set(key, value));

    const body = encodeBody(opts.body, headers, own.get('content-type'));
    const response = await send(
      new Request(url.href, { method, headers, body, signal: opts.signal }),
    );
    const data = await readBody(response);

    return response.ok
      ? { ok: true, status: response.status, data, response }
      : {
          ok: false,
          status: response.status,
          error: data as ErrorBody | string | undefined,
          response,
        };
  }

  const throwing =
    (method: ClientMethod): Untyped =>
    async (path, opts) => {
      const result = await request(method, path, opts);

      if (!result.ok) throw new ClientError(result.status, result.error, result.response);

      return result.data;
    };

  const safe =
    (method: ClientMethod): Untyped =>
    (path, opts) =>
      request(method, path, opts);
  const methods = <T>(make: (method: ClientMethod) => T) => ({
    get: make('GET'),
    post: make('POST'),
    put: make('PUT'),
    patch: make('PATCH'),
    delete: make('DELETE'),
  });

  // The calls are untyped inside; Client<R> types them by route.
  return { ...methods(throwing), safe: methods(safe) } as unknown as Client<R>;
}
