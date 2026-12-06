import { ResilienceError, TimeoutError } from '../errors';

/** Another policy refused the call: it never ran, so it's neither retried nor recorded. */
export const isRejection = (e: unknown) =>
  e instanceof ResilienceError && !(e instanceof TimeoutError);
