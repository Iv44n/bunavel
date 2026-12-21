import type { ValidationIssue } from '@bunavel/http';
import type { ErrorBody } from './interfaces';

/**
 * A non-2xx answer: its status, the parsed body and the response. The body is an ErrorBody when
 * the app sent one; text or undefined when something in between answered.
 */
export class ClientError extends Error {
  override readonly name = 'ClientError';

  constructor(
    readonly status: number,
    readonly body: ErrorBody | string | undefined,
    readonly response: Response,
  ) {
    super(`${response.status} ${response.statusText || 'error'}: ${response.url}`.trim());
  }

  /** The problems request validation found (a 400 from a route's schemas); else undefined. */
  get issues(): ValidationIssue[] | undefined {
    const issues = this.body && typeof this.body === 'object' ? this.body.issues : undefined;

    return Array.isArray(issues) ? issues : undefined;
  }
}
