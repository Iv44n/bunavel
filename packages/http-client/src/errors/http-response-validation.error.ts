import type { StandardSchemaV1 } from '@bunavel/core';
import { describeRequest } from '../utils/describe-request';
import { HttpClientError, type HttpClientErrorInit } from './http-client.error';

/** The response data failed the request's `schema`. */
export class HttpResponseValidationError extends HttpClientError {
  override name = 'HttpResponseValidationError';
  readonly issues: readonly StandardSchemaV1.Issue[];
  /** The data as received, before validation. */
  readonly data: unknown;

  constructor(
    init: HttpClientErrorInit & {
      response: Response;
      issues: readonly StandardSchemaV1.Issue[];
      data: unknown;
    },
  ) {
    const first = init.issues[0];
    const where = first?.path?.length
      ? ` at ${first.path.map((p) => String(typeof p === 'object' ? p.key : p)).join('.')}`
      : '';

    super(
      'VALIDATION',
      `${describeRequest(init.method, init.url)}: response failed validation${where}: ${first?.message ?? 'invalid'}`,
      { ...init, status: init.response.status },
    );
    this.issues = init.issues;
    this.data = init.data;
  }
}
