import type { CachedResponse } from './cached-response.interface';

/** What a route answered, as the route cache sees it (see captureResponse). */
export interface Captured {
  /** The value to send on. */
  value: unknown;
  /** The entry to store; undefined when the response isn't cacheable. */
  entry: CachedResponse | undefined;
  /**
   * Why it isn't cacheable, when that belongs to the route (a private, cookie-setting,
   * varying, oversized or streamed answer) rather than to this one response (its status):
   * the route cache then skips the key for a while.
   */
  uncacheable: 'route' | 'response' | undefined;
}
