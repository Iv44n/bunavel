import type { ValidationIssue } from '@bunavel/http';

/**
 * The JSON body of a bunavel error answer, as an HttpException sends it: `statusCode`,
 * `message` and any fields it was given, with `issues` when request validation failed (400).
 * Every built-in answer has `statusCode` and `message`; an exception built with its own body,
 * an exception filter or a handler's own error Response can send other fields, or another
 * shape altogether, so check before relying on one.
 */
export interface ErrorBody {
  statusCode?: number;
  message?: string;
  /** Each problem a request schema found: where (`in`), the field's `path`, and the message. */
  issues?: ValidationIssue[];
  [field: string]: unknown;
}
