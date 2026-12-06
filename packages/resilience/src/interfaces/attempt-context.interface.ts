/** What a resilient call's current attempt gets: its signal and number. */
export interface AttemptContext {
  /**
   * Aborted when this attempt times out (with the TimeoutError as its reason), or when the
   * caller's own signal aborts (the request's, the job's, or one passed as the last argument).
   */
  readonly signal: AbortSignal;
  /** 1 for the first attempt. */
  readonly attempt: number;
  readonly source: string | undefined;
}
