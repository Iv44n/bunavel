import { Catch, ValidationException, type Context, type ExceptionFilter } from 'bunavel';

/**
 * Invalid input answered as RFC 9457 problem details (`application/problem+json`), whatever schema
 * library produced the issues: the filter only sees bunavel's `{ in, path, message }` list.
 */
@Catch(ValidationException)
export class ProblemDetailsFilter implements ExceptionFilter<ValidationException> {
  catch(error: ValidationException, ctx: Context) {
    const body = {
      type: 'https://example.com/problems/invalid-request',
      title: 'Your request is not valid',
      status: 400,
      instance: new URL(ctx.req.url).pathname,
      'invalid-params': error.issues.map((issue) => ({
        name: issue.path ? `${issue.in}.${issue.path}` : issue.in,
        reason: issue.message,
      })),
    };

    return Response.json(body, {
      status: 400,
      headers: { 'content-type': 'application/problem+json' },
    });
  }
}
