import type { HttpMethod } from '../http-client.types';

/**
 * What failed: a non-2xx status (`'HTTP_STATUS'`), the client's timeout (`'TIMEOUT'`), the
 * connection (`'NETWORK'`), a body that isn't what it says (`'PARSE'`) or data the response
 * schema rejected (`'VALIDATION'`).
 */
export type HttpClientErrorCode = 'HTTP_STATUS' | 'TIMEOUT' | 'NETWORK' | 'PARSE' | 'VALIDATION';

export interface HttpClientErrorInit {
  method: HttpMethod;
  /** The request URL, credentials removed. */
  url: string;
  status?: number;
  response?: Response;
  /** Attempts made, the first included. */
  attempts?: number;
  cause?: unknown;
}

/**
 * Every error the client throws for a request, with what was sent and what came back. The
 * subclasses (HttpStatusError, HttpTimeoutError, HttpNetworkError, HttpParseError,
 * HttpResponseValidationError) each carry one `code`.
 *
 * A caller's abort is not wrapped: the signal's reason is thrown as it is.
 */
export class HttpClientError extends Error {
  override name = 'HttpClientError';
  readonly code: HttpClientErrorCode;
  readonly method: HttpMethod;
  readonly url: string;
  /** The response status, when a response arrived. */
  readonly status: number | undefined;
  /** The response, when one arrived. Its body is already read. */
  readonly response: Response | undefined;
  /** Attempts made, the first included. */
  attempts: number;

  constructor(code: HttpClientErrorCode, message: string, init: HttpClientErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.code = code;
    this.method = init.method;
    this.url = init.url;
    this.status = init.status;
    this.response = init.response;
    this.attempts = init.attempts ?? 1;
  }
}

/** Whether `error` is an HttpClientError, optionally with `code`. */
export function isHttpClientError(
  error: unknown,
  code?: HttpClientErrorCode,
): error is HttpClientError {
  return error instanceof HttpClientError && (code === undefined || error.code === code);
}
