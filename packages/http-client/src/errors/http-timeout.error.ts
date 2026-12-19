import { describeRequest } from '../utils/describe-request';
import { HttpClientError, type HttpClientErrorInit } from './http-client.error';

/** An attempt ran past the client's `timeout` (the response body included). */
export class HttpTimeoutError extends HttpClientError {
  override name = 'HttpTimeoutError';
  readonly timeoutMs: number;

  constructor(init: HttpClientErrorInit & { timeoutMs: number }) {
    super(
      'TIMEOUT',
      `${describeRequest(init.method, init.url)} timed out after ${init.timeoutMs}ms`,
      init,
    );
    this.timeoutMs = init.timeoutMs;
  }
}
