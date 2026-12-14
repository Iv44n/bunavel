import { ErrorMappers, HttpException, Injectable, inject } from 'bunavel';
import { isAPIError } from 'better-auth/api';

/**
 * Better Auth reports client errors (a taken email, a wrong password) as APIError. Answer
 * those with their own status and message instead of a 500.
 */
@Injectable()
export class BetterAuthErrors {
  constructor() {
    inject(ErrorMappers).add((error) => {
      if (!isAPIError(error) || error.statusCode >= 500) return undefined;

      return new HttpException(
        error.statusCode,
        { message: error.body?.message ?? error.message, code: error.body?.code },
        { cause: error },
      );
    });
  }
}
