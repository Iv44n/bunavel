/** A response with its body read into `data`. */
export interface HttpResponse<T> {
  readonly status: number;
  readonly statusText: string;
  /** Whether the status is 2xx. */
  readonly ok: boolean;
  readonly headers: Headers;
  /** The final URL, after redirects. */
  readonly url: string;
  readonly data: T;
  /** Attempts made, the first included. */
  readonly attempts: number;
  /** The fetch Response. Its body is already read, except with `responseType: 'stream'`. */
  readonly raw: Response;
}
