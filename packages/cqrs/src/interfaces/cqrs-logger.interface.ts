export interface CqrsLogger {
  error(message: string, error: unknown): void;
  /** Warnings (a saga's queue growing). Without it they go to `error()`. */
  warn?(message: string): void;
}
