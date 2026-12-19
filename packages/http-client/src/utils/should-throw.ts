import type { ThrowOnStatus } from '../http-client.types';

/** Whether a response with `status` throws an HttpStatusError. */
export function shouldThrow(throwOnStatus: ThrowOnStatus, status: number): boolean {
  if (typeof throwOnStatus === 'function') return throwOnStatus(status);

  return throwOnStatus && (status < 200 || status > 299);
}
