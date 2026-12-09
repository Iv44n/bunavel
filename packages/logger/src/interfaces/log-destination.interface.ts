/** Something lines can be written to: a Bun FileSink, a Node stream, your own object. */
export interface WritableLike {
  write(chunk: string): unknown;
  flush?(): unknown;
  end?(): unknown;
}

/**
 * Another logger lines are handed to, already structured: pino (`(fields, msg)`) or a
 * console-like object (`(line)`). Detected by its methods; no dependency on either.
 */
export interface LoggerLike {
  info(...args: unknown[]): unknown;
  warn(...args: unknown[]): unknown;
  error(...args: unknown[]): unknown;
  debug?(...args: unknown[]): unknown;
  trace?(...args: unknown[]): unknown;
  fatal?(...args: unknown[]): unknown;
}

/**
 * `'stdout'` (default) or `'stderr'` through a buffered `Bun.stdout.writer()`; `{ path }` a
 * file opened for appending; a WritableLike; or a LoggerLike (pino, console) that takes over
 * formatting and output.
 */
export type LogDestination = 'stdout' | 'stderr' | { path: string } | WritableLike | LoggerLike;
