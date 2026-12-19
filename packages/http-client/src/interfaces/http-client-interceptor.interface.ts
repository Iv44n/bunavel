import type { Awaitable } from '../http-client.types';
import type { OutgoingRequest } from './outgoing-request.interface';

/**
 * Hooks around every request of a client, run in the order given. Any of them may be async.
 * An `onRequest` or `onResponse` that throws fails the request with its error, as it is,
 * without retrying it.
 *
 *   const auth: HttpClientInterceptor = {
 *     onRequest: async (req) => req.headers.set('authorization', `Bearer ${await tokens.get()}`),
 *   };
 */
export interface HttpClientInterceptor {
  /** Before each attempt is sent, retries included. */
  onRequest?(request: OutgoingRequest): Awaitable<void>;
  /**
   * After each attempt's response arrives, before its status is checked: return a Response to
   * use in its place.
   */
  onResponse?(response: Response, request: OutgoingRequest): Awaitable<Response | void>;
  /**
   * Once, when the request fails for good (after its last attempt). One that throws is
   * skipped: the others still run, and the request fails with its own error.
   */
  onError?(error: unknown, request: OutgoingRequest): Awaitable<void>;
}
