export interface ExecuteOptions<T> {
  /** Aborts the call (and its retries) when it aborts; each attempt's signal follows it. */
  signal?: AbortSignal;
  /** Labels this call's events and errors. */
  source?: string;
  /** Answer instead of throwing, for errors `fallbackIf` accepts (default: all but 4xx). */
  fallback?: (error: unknown) => T | PromiseLike<T>;
  fallbackIf?: (error: unknown) => boolean;
}
