import { describeRequest } from '../utils/describe-request';
import { HttpClientError, type HttpClientErrorInit } from './http-client.error';

/** A response with a status the client was told to throw on (any non-2xx by default). */
export class HttpStatusError extends HttpClientError {
  override name = 'HttpStatusError';
  declare readonly status: number;
  declare readonly response: Response;
  /** The response body, read as `'auto'` does: JSON, text, or undefined when empty. */
  readonly body: unknown;

  constructor(init: HttpClientErrorInit & { response: Response; body: unknown }) {
    const { response } = init;
    const text = response.statusText ? ` ${response.statusText}` : '';

    super(
      'HTTP_STATUS',
      `${describeRequest(init.method, init.url)} answered ${response.status}${text}`,
      { ...init, status: response.status },
    );
    this.body = init.body;
  }

  get headers(): Headers {
    return this.response.headers;
  }
}
