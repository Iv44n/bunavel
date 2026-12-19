import type { Context } from '@bunavel/http';
import { toResponse } from '@bunavel/http/internal';
import type { Captured } from '../interfaces/captured.interface';
import type { ResolvedHttpCacheOptions } from '../interfaces/resolved-http-cache-options.interface';
import { isStreamedValue } from './is-streamed-value';
import { readCapped } from './read-capped';
import { setsCookies } from './sets-cookies';
import { uncacheableReason } from './uncacheable-reason';
import { withContextHeaders } from './with-context-headers';

/**
 * Turns a handler's value into what the route cache stores: its status, the stored headers
 * and the body. A value that can't be cached (a stream, a file, an uncacheable response) is
 * passed on untouched, as is a body larger than `maxBodySize`, once read. `varied` are the
 * request headers the key holds (see uncacheableReason).
 */
export async function captureResponse(
  value: unknown,
  ctx: Context,
  options: ResolvedHttpCacheOptions,
  varied: ReadonlySet<string>,
): Promise<Captured> {
  if (isStreamedValue(value)) return { value, entry: undefined, uncacheable: 'route' };

  // A Response of the handler's own, or the one the route would make of its value (with the
  // status and headers set on ctx).
  const own = value instanceof Response;
  const res = own ? value : toResponse(value, ctx);

  // A taken-over request (a WebSocket upgrade) has no response.
  if (!(res instanceof Response)) return { value, entry: undefined, uncacheable: 'route' };

  const headers = own ? withContextHeaders(res.headers, ctx) : res.headers;

  const reason =
    uncacheableReason(res.status, headers, varied) ?? (setsCookies(ctx) ? 'route' : undefined);

  if (reason !== undefined) return { value, entry: undefined, uncacheable: reason };

  const body = await readCapped(res, options.maxBodySize);

  if (body instanceof Response) return { value: body, entry: undefined, uncacheable: 'route' };

  const stored: [string, string][] = [];

  for (const [name, v] of headers) if (options.headers.has(name)) stored.push([name, v]);

  return {
    // The body was read: send the same bytes on, with every header the route set. A 204 or
    // 205 must have no body at all, not an empty one.
    value: new Response(body.byteLength === 0 ? null : body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    }),
    entry: {
      status: res.status,
      headers: stored,
      body: Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64'),
    },
    uncacheable: undefined,
  };
}
