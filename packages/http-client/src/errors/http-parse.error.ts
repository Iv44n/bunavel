import { describeRequest } from '../utils/describe-request';
import { HttpClientError, type HttpClientErrorInit } from './http-client.error';

/** A response body that couldn't be read as asked: JSON that doesn't parse, for one. */
export class HttpParseError extends HttpClientError {
  override name = 'HttpParseError';

  constructor(init: HttpClientErrorInit & { response: Response; cause: unknown }) {
    const reason = init.cause instanceof Error ? init.cause.message : String(init.cause);

    super(
      'PARSE',
      `${describeRequest(init.method, init.url)}: could not read the response body (${reason})`,
      { ...init, status: init.response.status },
    );
  }
}
