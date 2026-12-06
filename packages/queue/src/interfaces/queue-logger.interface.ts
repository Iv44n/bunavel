export interface QueueLogger {
  warn(message: string): void;
  error(message: string, error: unknown): void;
}
