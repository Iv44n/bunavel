import type { Context } from '@bunavel/http';

/** A handler's value that answers with a stream or a file: run, never stored. */
export function uncacheable(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;

  if (value instanceof ReadableStream || value instanceof Blob) return true;

  return Symbol.asyncIterator in value;
}

/**
 * An abort of the call itself: the client's disconnect, or an interceptor's `next({ signal })`
 * giving up. An AbortError or TimeoutError the handler threw on its own (its fetch timed out)
 * is a failure like any other.
 */
export function isAbort(error: unknown, ctx: Context): boolean {
  if (ctx.req.signal.aborted && error === ctx.req.signal.reason) return true;

  const call = (ctx as unknown as { _call?: { isAbortReason(e: unknown): boolean } })._call;

  return call?.isAbortReason(error) === true;
}
