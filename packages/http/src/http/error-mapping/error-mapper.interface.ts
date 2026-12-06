import type { Context } from '../context';
import type { HttpException } from '../exceptions/http.exception';

/**
 * Turns a known non-HTTP error into an HttpException, or returns undefined to leave it alone.
 * Mappers run before exception filters pick a handler, so a filter that formats
 * HttpExceptions also formats mapped errors. Register with `app.mapErrors(...)`.
 *
 *   app.mapErrors((error) =>
 *     error instanceof PaymentDeclined ? new HttpException(402, 'Payment declined') : undefined,
 *   );
 */
export type ErrorMapper = (error: unknown, ctx: Context) => HttpException | undefined;
