import type { ErrorBody } from './error-body.interface';

/** A 2xx answer, from a `safe` call. */
export interface SafeSuccess<T> {
  ok: true;
  status: number;
  data: T;
  response: Response;
}

/**
 * Any other answer, from a `safe` call, with its parsed body as `error`. For a status the route
 * declares in its response schema map, `Status` is that status and `Body` its schema's output.
 * Otherwise the body is an ErrorBody when the app sent one, and text or undefined when something
 * in between answered (a proxy's HTML page).
 */
export interface SafeFailure<
  Status extends number = number,
  Body = ErrorBody | string | undefined,
> {
  ok: false;
  status: Status;
  error: Body;
  response: Response;
}

/** What a `safe` call resolves with: check `ok`, then read `data` or `error`. */
export type SafeResult<T, Failure = SafeFailure> = SafeSuccess<T> | Failure;
