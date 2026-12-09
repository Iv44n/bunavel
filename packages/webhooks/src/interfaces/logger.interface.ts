/** Where the package logs. Default: the console, prefixed `[bunavel:webhooks]`. */
export interface WebhooksLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error?: unknown): void;
}
