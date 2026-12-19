import type { StandardSchemaV1 } from '@bunavel/core';
import { Context } from '../context';
import type { ResponseIssue, ResponseSchema } from './interfaces/response-schemas.interface';
import { ResponseValidationError } from './response-validation.error';
import { isRawBody } from './utils/is-raw-body';
import { schemaForStatus } from './utils/schema-for-status';

/**
 * Runs a value through the response schema for its status and returns the schema's output
 * (a Promise of it for an async schema). Throws ResponseValidationError when it fails.
 */
export type ResponseSerializer = (value: unknown, ctx: unknown) => unknown;

/**
 * Compiles a ResponseSchema once (`where` prefixes a boot error about the schema). The status
 * is the one the response will be sent with: what `ctx.status()` set, else 200, or 204 for a
 * null/undefined value (as the response is built). Passed through as they are: raw bodies (a
 * Response, a file, bytes, a stream), statuses without a schema, an @Sse() route's event
 * source, and anything that isn't an HTTP route's result (a global interceptor also sees
 * GraphQL, WebSocket and microservice calls).
 */
export function createSerializer(spec: ResponseSchema, where: string): ResponseSerializer {
  const pick = schemaForStatus(spec, where);

  return (value, ctx) => {
    if (!(ctx instanceof Context) || ctx.route.sse === true || isRawBody(value)) return value;

    const status = ctx._status || (value === undefined || value === null ? 204 : 200);
    const schema = pick(status, value);

    if (schema === undefined) return value;

    const result = schema['~standard'].validate(value);

    if (result instanceof Promise) return result.then((r) => unwrap(r, status, ctx));

    return unwrap(result, status, ctx);
  };
}

function unwrap(result: StandardSchemaV1.Result<unknown>, status: number, ctx: Context): unknown {
  if (!result.issues) return result.value;

  const route = ctx.route;
  const issues: ResponseIssue[] = result.issues.map((issue) => ({
    path: (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.'),
    message: issue.message,
  }));

  throw new ResponseValidationError(
    status,
    issues,
    `${route.method} ${route.path} (${route.controller.name}.${route.handler})`,
  );
}
