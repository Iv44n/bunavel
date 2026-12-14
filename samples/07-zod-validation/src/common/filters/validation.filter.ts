import { Catch, ValidationException, type Context, type ExceptionFilter } from 'bunavel';

/**
 * The app's own error shape for invalid input: 422 with one entry per problem, instead of the
 * default 400 `{ statusCode, message, issues }`. Other errors keep their default response.
 */
@Catch(ValidationException)
export class ValidationFilter implements ExceptionFilter<ValidationException> {
  catch(error: ValidationException, ctx: Context) {
    ctx.status(422);

    return {
      type: 'validation_error',
      title: 'Your request has invalid fields',
      errors: error.issues.map((issue) => ({
        location: issue.in,
        field: issue.path || null,
        message: issue.message,
      })),
    };
  }
}
