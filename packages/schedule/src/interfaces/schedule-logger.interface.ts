export interface ScheduleLogger {
  warn(message: string): void;
  error(message: string, error: unknown): void;
}
