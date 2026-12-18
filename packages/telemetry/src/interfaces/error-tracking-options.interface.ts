/** Lines of source attached around the frames of an error that point at app files. */
export interface SourceContextOptions {
  /** Lines shown before and after the frame's line. Default 3. */
  lines?: number;
  /** App frames given context, from the top of the stack. Default 3. */
  frames?: number;
  /**
   * The app's directory: only files under it are read (dotfiles never). Default
   * `process.cwd()`.
   */
  root?: string;
}

/** Which errors that escape to the process are recorded as spans. */
export interface UnhandledErrorOptions {
  /** `uncaughtException`, seen through `uncaughtExceptionMonitor`. Default true. */
  exceptions?: boolean;
  /**
   * `unhandledRejection`. Default false: it needs a listener of its own, and bunavel then
   * does what Bun would have done (exit 1, or the warning and exit code), unless the app has
   * a listener too.
   */
  rejections?: boolean;
}

/** How errors recorded on spans are described. */
export interface ErrorTrackingOptions {
  /**
   * Causes followed from the recorded error (`Error.cause`, `AggregateError.errors`), each
   * appended to `exception.stacktrace` as `Caused by:`. Default 8; 0 records the error alone.
   */
  maxCauseDepth?: number;
  /** Errors listed from one AggregateError. Default 10. */
  maxAggregateErrors?: number;
  /**
   * Source lines around the top app frames (under the app's directory, not `node_modules`),
   * read through source maps when the file has one. Off by default; `true` for the defaults.
   */
  sourceContext?: SourceContextOptions | boolean;
  /**
   * Errors that escape to the process, recorded as spans: `true` for both kinds, `false` for
   * neither. Default: uncaught exceptions only.
   */
  unhandled?: UnhandledErrorOptions | boolean;
}

/** ErrorTrackingOptions with defaults applied. */
export interface ResolvedErrorTracking {
  maxCauseDepth: number;
  maxAggregateErrors: number;
  /** Undefined: no source context. `root` is a real path. */
  sourceContext: { lines: number; frames: number; root: string } | undefined;
  unhandled: { exceptions: boolean; rejections: boolean };
}
