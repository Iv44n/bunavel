import { statusOf } from './status-of';

/**
 * A client error (4xx) means the request itself is wrong: retrying or blaming the dependency
 * won't help. 408 and 429 are the exception: they are pushback, so they count.
 */
export function isClientError(error: unknown): boolean {
  const s = statusOf(error);

  return s !== undefined && s >= 400 && s < 500 && s !== 408 && s !== 429;
}
