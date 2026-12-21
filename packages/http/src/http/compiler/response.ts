import { fromFile, isBunFile } from '../../utils/file-responses';
import type { Context } from '../context';

/** Return this from a handler that has taken over the request (e.g. a WebSocket upgrade). */
export const NO_RESPONSE: unique symbol = Symbol.for('bunavel:no-response');

// ------------------------------------------------------------------ response

const TEXT = 'text/plain;charset=utf-8';
/**
 * An empty string answers as text/plain. Bun types a non-empty string body itself as it sends
 * it, but leaves an empty one untyped, which reads like no body at all (a handler that returned
 * nothing): the type tells a client the answer was ''.
 */
const EMPTY_TEXT: ResponseInit = { headers: { 'content-type': TEXT } };

/** `''` with the handler's status and headers, typed text/plain unless it set a type. */
function emptyText(status: number | undefined, set: Headers | undefined): Response {
  if (set?.has('content-type')) return new Response('', { status, headers: set });

  const headers = new Headers(set);

  headers.set('content-type', TEXT);

  return new Response('', { status, headers });
}

export function toResponse(value: unknown, ctx: Context): Response {
  if (value instanceof Response)
    return ctx._headers === undefined ? value : withHeaders(value, ctx);

  if (value === NO_RESPONSE) return undefined as unknown as Response;

  // Fast path: handler didn't touch status/headers.
  if (ctx._status === 0 && ctx._headers === undefined) {
    if (typeof value === 'string')
      return value === '' ? new Response('', EMPTY_TEXT) : new Response(value);

    if (value === undefined || value === null) return new Response(null, { status: 204 });

    if (isBunFile(value)) return fromFile(new Response(value), value);

    if (
      value instanceof Blob ||
      value instanceof ReadableStream ||
      value instanceof ArrayBuffer ||
      value instanceof Uint8Array
    ) {
      return new Response(value);
    }

    return Response.json(value);
  }

  const init: ResponseInit = { status: ctx._status || undefined, headers: ctx._headers };

  if (typeof value === 'string')
    return value === '' ? emptyText(init.status, ctx._headers) : new Response(value, init);

  if (value === undefined || value === null)
    return new Response(null, { ...init, status: ctx._status || 204 });

  if (isBunFile(value)) return fromFile(new Response(value, init), value);

  if (
    value instanceof Blob ||
    value instanceof ReadableStream ||
    value instanceof ArrayBuffer ||
    value instanceof Uint8Array
  ) {
    return new Response(value, init);
  }

  return Response.json(value, init);
}

/**
 * Headers set with ctx.header() (by a guard, interceptor or the handler) also apply to a
 * Response the handler built itself; the Response's own headers win.
 */
function withHeaders(res: Response, ctx: Context): Response {
  const extra = ctx._headers!;

  const merge = (into: Headers) => {
    // Set-Cookie is the one header that repeats: add ctx's cookies to the Response's own.
    for (const cookie of extra.getSetCookie()) into.append('set-cookie', cookie);

    for (const [name, value] of extra) {
      if (name !== 'set-cookie' && !into.has(name)) into.set(name, value);
    }
  };

  try {
    merge(res.headers);

    return res;
  } catch {
    // Immutable headers (a Response from fetch()): copy into a new Response.
    const headers = new Headers(res.headers);

    merge(headers);

    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}
