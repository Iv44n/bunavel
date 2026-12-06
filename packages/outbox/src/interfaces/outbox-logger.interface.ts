export interface OutboxLogger {
  debug(message: string): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error: unknown): void;
}
