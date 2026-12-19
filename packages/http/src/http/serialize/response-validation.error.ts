import type { ResponseIssue } from './interfaces/response-schemas.interface';

/**
 * A handler's return value failed its response schema. Not an HttpException on purpose: like
 * any unexpected error it is logged through `onUnhandledError` (with the issues in its message)
 * and answered with a bare 500, so nothing about the body reaches the client. Catch it in an
 * exception filter to answer otherwise.
 */
export class ResponseValidationError extends Error {
  constructor(
    /**
     * The status of the response the schema was chosen for (not this error's own status,
     * which is a 500).
     */
    readonly responseStatus: number,
    readonly issues: ResponseIssue[],
    /** Where it happened: `GET /users/:id (UsersController.findOne)`. */
    readonly where: string,
  ) {
    super(
      `Response for ${where} failed its ${responseStatus} schema: ` +
        issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '),
    );
    this.name = 'ResponseValidationError';
  }
}
