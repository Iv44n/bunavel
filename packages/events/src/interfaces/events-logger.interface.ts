export interface EventsLogger {
  error(message: string, error: unknown): void;
}
