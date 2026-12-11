import { BadRequestException } from '../exceptions/http-exceptions';
import { HttpException } from '../exceptions/http.exception';
import type { ErrorMapper } from './error-mapper.interface';

type Issue = { message: string; path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> };

function issuesOf(error: unknown): Issue[] | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const issues = (error as { issues?: unknown }).issues;

  if (!Array.isArray(issues) || issues.length === 0) return undefined;

  const ok = issues.every(
    (i: unknown) =>
      typeof i === 'object' &&
      i !== null &&
      typeof (i as { message?: unknown }).message === 'string' &&
      ((i as { path?: unknown }).path === undefined ||
        Array.isArray((i as { path?: unknown }).path)),
  );

  return ok ? (issues as Issue[]) : undefined;
}

/**
 * Maps schema-validation errors thrown in your own code (zod's `parse()`, valibot's `parse()`,
 * anything carrying Standard Schema `issues`) to a 400 with the same body as route validation,
 * minus `in`. Opt in with `app.mapErrors(validationErrors())`: off by default, since a schema
 * that fails on server-side data (a third-party response) would then answer 400 and show its
 * issue messages to the client. Route schemas (`@Post('/', { body })`) need no mapper.
 */
export function validationErrors(): ErrorMapper {
  return (error) => {
    if (error instanceof HttpException) return undefined;

    const issues = issuesOf(error);

    if (!issues) return undefined;

    return new BadRequestException(
      {
        message: 'Validation failed',
        issues: issues.map((issue) => ({
          path: (issue.path ?? [])
            .map((p) => String(typeof p === 'object' && p !== null ? p.key : p))
            .join('.'),
          message: issue.message,
        })),
      },
      { cause: error },
    );
  };
}
