/** A response as `CacheInterceptor` stores it (as JSON). */
export interface CachedResponse {
  /** Status code. */
  status: number;
  /** The stored headers, as [name, value] pairs. */
  headers: [string, string][];
  /** The body, base64. */
  body: string;
}
