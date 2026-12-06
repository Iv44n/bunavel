export interface PubSubLogger {
  warn(message: string): void;
  error(message: string, error: unknown): void;
}
