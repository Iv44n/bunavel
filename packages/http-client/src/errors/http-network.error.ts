import { describeRequest } from '../utils/describe-request';
import { HttpClientError, type HttpClientErrorInit } from './http-client.error';

/**
 * No response: the connection was refused or reset, the host didn't resolve, TLS failed, or
 * the transport threw. `cause` is the transport's error.
 */
export class HttpNetworkError extends HttpClientError {
  override name = 'HttpNetworkError';
  /** The socket error code fetch reported (`ECONNREFUSED`, `ENOTFOUND`...), if any. */
  readonly systemCode: string | undefined;

  constructor(init: HttpClientErrorInit & { cause: unknown }) {
    const systemCode = codeOf(init.cause);
    const reason = init.cause instanceof Error ? init.cause.message : String(init.cause);

    super('NETWORK', `${describeRequest(init.method, init.url)} failed: ${reason}`, init);
    this.systemCode = systemCode;
  }
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;

  return typeof error.code === 'string' ? error.code : undefined;
}
