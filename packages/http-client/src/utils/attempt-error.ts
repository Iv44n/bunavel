import { HttpClientError } from '../errors/http-client.error';
import { HttpNetworkError } from '../errors/http-network.error';
import { HttpParseError } from '../errors/http-parse.error';
import { HttpTimeoutError } from '../errors/http-timeout.error';
import type { HttpMethod } from '../http-client.types';

export interface AttemptErrorContext {
  method: HttpMethod;
  url: string;
  /** The caller's (and the call's) signal: its abort is thrown as it is. */
  outer: AbortSignal | undefined;
  /** This attempt's own timeout. */
  timeout: AbortSignal | undefined;
  timeoutMs: number | undefined;
  /** The response, when the error came while reading its body. */
  response?: Response;
}

/**
 * What an attempt that threw failed with: the caller's abort reason, an HttpTimeoutError when
 * its own timeout fired, an HttpParseError for a body that didn't parse, else an
 * HttpNetworkError. Which signal fired is read from the signals themselves, not from the
 * error fetch threw: the Bun docs don't name the error an aborted fetch rejects with.
 */
export function attemptError(error: unknown, ctx: AttemptErrorContext): unknown {
  if (ctx.outer?.aborted) return ctx.outer.reason;

  const init = { method: ctx.method, url: ctx.url, response: ctx.response, cause: error };

  if (ctx.timeout?.aborted) return new HttpTimeoutError({ ...init, timeoutMs: ctx.timeoutMs ?? 0 });

  if (error instanceof HttpClientError) return error;

  if (error instanceof SyntaxError && ctx.response)
    return new HttpParseError({ ...init, response: ctx.response });

  return new HttpNetworkError(init);
}
