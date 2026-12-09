/** Where the package logs: the app's logger, or the console by default. */
export interface WorkflowLogger {
  debug(message: string): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error: unknown): void;
}
